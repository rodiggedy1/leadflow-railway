// The "Sync <day>" button is hidden on every Bookings screen (owner, 2026-12-23, after a day sync was followed by a
// database outage). Offline, no data. The server action stays, so only the screens are checked here.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const SCREENS = [
  "client/src/pages/BaseboardBookings.tsx",
  "client/src/pages/BookingsCRMExactLive.tsx",
  "client/src/components/NativeBookingsWorkspace.tsx",
];

describe("Bookings day-sync button is hidden", () => {
  it("no Bookings screen shows or starts a day sync", () => {
    for (const file of SCREENS) {
      const source = read(file);
      expect(source, file).not.toContain("syncLeadflowJobsDate.mutate(");
      expect(source, file).not.toContain("Syncing…");
      expect(source, file).not.toMatch(/`Sync \$\{/);
    }
  });

  it("the server action and the other Launch27 buttons are unchanged", () => {
    expect(read("server/leadflowJobsRouter.ts")).toContain("syncDate: bookingsAgentProcedure");
    const page = read("client/src/pages/BaseboardBookings.tsx");
    expect(page).toContain("model.refreshLeadflowJobDetails.mutate(undefined, {");
    expect(page).toContain("model.importLeadflowJobs.mutate(undefined, {");
    expect(page).toContain("onClick={() => setCancelOpen(true)}");
  });
});
