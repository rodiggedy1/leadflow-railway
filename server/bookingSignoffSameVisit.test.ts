// Owner, 2026-12-26: the customer's signature and the team's photos belong to the visit that was cleaned. The Booking CRM
// must show that visit's sign-off and photos, never a later (future) visit of the same booking.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workspace = readFileSync(new URL("../client/src/components/NativeBookingsWorkspace.tsx", import.meta.url), "utf8");
const router = readFileSync(new URL("./leadflowJobsRouter.ts", import.meta.url), "utf8");

describe("Booking CRM sign-off and photos follow the cleaned visit", () => {
  it("a booking opened from its day asks for that day's visit by its own visit id", () => {
    expect(workspace).toContain('const openVisitJobId = active?.source === "booking" ? activeAppointmentJobId ?? lastCleanedVisitJobId : null;');
    expect(workspace).toContain("? openVisitJobId !== null ? `leadflow:${openVisitJobId}` : `${active.source}:${active.id}`");
  });
  it("a booking opened on its own uses its latest visit up to today, never a future one", () => {
    expect(workspace).toContain('.filter(item => item.date <= (appointmentsQuery.data?.today ?? "") && !INACTIVE_APPOINTMENT_STATES.includes(item.state))');
    expect(workspace).toContain(".sort((x, y) => y.date.localeCompare(x.date) || y.jobId - x.jobId)[0]?.jobId ?? null");
  });
  it("sign-off, photos and portal state all use the same visit", () => {
    expect(workspace.match(/\{ bookingKey: activePhotoBookingKey \}/g)?.length).toBeGreaterThanOrEqual(3);
    expect(workspace).toContain("trpc.leadflowJobs.staffSignoff.useQuery(");
    expect(workspace).toContain("trpc.leadflowJobs.staffPhotos.useQuery(");
  });
  it("a visit id is read as that exact visit on the server (no date guessing)", () => {
    expect(router).toContain('if (source === "leadflow") return sourceId;');
    expect(router).toContain(".from(cleanerPortalJobSignoffs).where(eq(cleanerPortalJobSignoffs.leadflowJobId, operationalJobId))");
  });
});
