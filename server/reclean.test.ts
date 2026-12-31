// Reclean (owner, 2026-12-16): Book again as a one-time cleaning, the last cleaning's team, $0 (editable), and no automatic
// booking confirmation text. Offline source checks; the booking itself is tested in bookAgain.localdb.test.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const router = readFileSync("server/bookingsRouter.ts", "utf8");
const dialog = readFileSync("client/src/components/BookAgainDialog.tsx", "utf8");
const page = readFileSync("client/src/pages/BookingsCRMExactLive.tsx", "utf8");

describe("Reclean", () => {
  it("no booking confirmation text for a reclean; Book again still sends it", () => {
    expect(router).toContain("if (!input.reclean) void sendBookingCompletionNotifications(result.bookingId)");
    expect(router.match(/sendBookingCompletionNotifications\(result\.bookingId\)/g)).toHaveLength(1);
  });
  it("the price stays $0.01 or more for Book again; the reclean price ($0 or more) is separate", () => {
    expect(router).toContain("priceCents: z.number().int().min(1).max(1_000_000).nullable(),");
    expect(router).toContain("reclean: z.object({ priceCents: z.number().int().min(0).max(1_000_000) }).strict().optional(),");
  });
  it("the popup starts at $0, one time, with the last cleaning's team; a Reclean button sits next to Book again", () => {
    expect(dialog).toContain('setPrice(reclean ? "0.00" : (draft.data.priceCents / 100).toFixed(2));');
    expect(dialog).toContain('frequency: "one-time"');
    expect(dialog).toContain("reclean ? draft.data?.lastTeam ?? draft.data?.team : draft.data?.team");
    expect(page).toContain('onClick={() => onReclean(active.source === "booking" ? { bookingId: active.id } : { launch27JobId: active.id })}>Reclean</button>');
  });
  it("a reclean is marked when booked and reads Reclean in the list and as a badge in the booking", () => {
    expect(readFileSync("server/bookAgainService.ts", "utf8")).toContain('bookingSource: input.reclean ? "reclean" : "popup"');
    expect(router).toContain('reclean: row.source === "reclean",');
    expect(page).toContain('<em>{row.reclean ? "Reclean" : sourceLabel(row)}');
    expect(page).toContain('{active.reclean && <span className="bcr-v10-reclean">Reclean</span>}');
    expect(page).toContain(': active.reclean ? "Reclean" : "LeadFlow booking"');
  });
});
