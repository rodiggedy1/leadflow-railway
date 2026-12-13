// Team portal corrections (owner, 2026-12-13): wiring and wording checks for the Booking CRM buttons and the portal's
// future-job refusal. Behaviour is covered against a real local database in portalJobCorrection.localdb.test.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TRPCError } from "@trpc/server";
import { FUTURE_JOB_COMPLETE_MESSAGE, refuseFutureJob } from "./cleanerPortalSignoffRouter";
import { portalCompletedRescheduleMessage } from "./portalJobCorrectionService";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("team portal corrections", () => {
  it("the portal refuses sign-off and completion only for jobs dated after today (New York)", () => {
    expect(() => refuseFutureJob({ jobDate: "2026-12-14" }, "2026-12-13")).toThrow(FUTURE_JOB_COMPLETE_MESSAGE);
    expect(() => refuseFutureJob({ jobDate: "2026-12-14" }, "2026-12-13")).toThrow(TRPCError);
    expect(() => refuseFutureJob({ jobDate: "2026-12-13" }, "2026-12-13")).not.toThrow();
    expect(() => refuseFutureJob({ jobDate: "2026-12-12" }, "2026-12-13")).not.toThrow();
    const router = read("./cleanerPortalSignoffRouter.ts");
    for (const name of ["saveSignature", "saveNotHome", "completeAfterSignoff"]) {
      const body = router.slice(router.indexOf(`  ${name}: cleanerProcedure`));
      expect(body.slice(0, body.indexOf("\n  }),")), name).toContain("refuseFutureJob(job);");
    }
    // Viewing stays allowed.
    const view = router.slice(router.indexOf("  getForJob: cleanerProcedure"), router.indexOf("  saveSignature: cleanerProcedure"));
    expect(view).not.toContain("refuseFutureJob");
  });

  it("the reschedule refusal names the team and the way out", () => {
    expect(portalCompletedRescheduleMessage("Johanna Torres")).toBe("This appointment is marked completed in the portal by Johanna Torres — reopen it first (Booking CRM → Reopen job), or keep it as done.");
    expect(portalCompletedRescheduleMessage(null)).toContain("by the team");
    expect(read("./bookingRescheduleService.ts")).toMatch(/portalCompletedVisits\(tx, moves\.map\(move => move\.row\.id\)\)[\s\S]{0,120}badRequest\(portalCompletedRescheduleMessage/);
  });

  it("the Booking CRM shows Reopen job on Field management and Remove photo in the photo viewer, each with a confirmation", () => {
    const page = read("../client/src/pages/BookingsCRMExactLive.tsx");
    const ui = read("../client/src/components/PortalJobCorrections.tsx");
    expect(page).toContain('import { PortalJobStatus, RemovePortalPhoto } from "@/components/PortalJobCorrections";');
    expect(page).toContain('{shownTab === "field" && <PortalJobStatus bookingKey={model.activePhotoBookingKey} />}');
    expect(page).toMatch(/<RemovePortalPhoto key=\{activePhoto\.id\} bookingKey=\{model\.activePhotoBookingKey\} photoId=\{activePhoto\.id\} onRemoved=\{\(\) => setPhotoLightbox\(null\)\} \/>/);
    for (const text of ["Reopen job", "Yes, reopen job", "Keep as done", "Remove photo", "Yes, remove", "Keep photo", "Nothing is sent to the customer or the team.", "Nothing is sent to anyone."])
      expect(ui).toContain(text);
    // Both actions only run from the confirmation step, and refresh the drawer and the Activity tab afterwards.
    expect(ui.match(/reopen\.mutate\(/g)).toHaveLength(1);
    expect(ui.match(/remove\.mutate\(/g)).toHaveLength(1);
    expect(ui).toContain("utils.bookings.activity.invalidate()");
  });

  it("the staff procedures are Booking CRM only (bookings permission) and send nothing", () => {
    const router = read("./leadflowJobsRouter.ts");
    for (const name of ["staffPortalState", "staffReopenPortalJob", "staffRemovePortalPhoto"]) expect(router).toContain(`  ${name}: bookingsAgentProcedure.`);
    const service = read("./portalJobCorrectionService.ts");
    expect(service).not.toMatch(/sendSms|openphone|twilio|stripe|storageDelete/i);
  });
});
