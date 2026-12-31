// The customer's photo page (owner-approved 2026-12-31): the signed link and the page's pure pieces. Invented data only.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  extrasOf, firstNameOf, isRecurringVisit, issuePhotoToken, localTimeOf, orderPhotos, PHOTO_PAGE_DAYS, photoPageUrl, readPhotoToken,
  recleanCardBody, reportAllowed, serviceOf,
} from "./photoPage";
import { CARD_BOARD_HINTS } from "./boardRouting";

const SECRET = "test-secret-for-photo-links-0123456789";
const NOW = Date.parse("2026-12-31T15:00:00Z");
const DAY = 86_400_000;

describe("photo page link", () => {
  it("reads back the cleaning it was made for, and is short", () => {
    const token = issuePhotoToken(4321, NOW, SECRET);
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(readPhotoToken(token, NOW, SECRET)).toBe(4321);
    expect(photoPageUrl(token)).toBe(`https://quote.maidinblack.com/photos/${token}`);
  });

  it("works for 60 days, then stops", () => {
    const token = issuePhotoToken(7, NOW, SECRET);
    expect(PHOTO_PAGE_DAYS).toBe(60);
    expect(readPhotoToken(token, NOW + 59 * DAY, SECRET)).toBe(7);
    expect(readPhotoToken(token, NOW + 60 * DAY + 1000, SECRET)).toBeNull();
  });

  it("refuses a changed link, another cleaning's id, another server's secret and junk", () => {
    const token = issuePhotoToken(55, NOW, SECRET);
    const bytes = Buffer.from(token, "base64url");
    bytes.writeUInt32BE(56, 0);
    expect(readPhotoToken(bytes.toString("base64url"), NOW, SECRET)).toBeNull();
    const flipped = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
    expect(readPhotoToken(flipped, NOW, SECRET)).toBeNull();
    expect(readPhotoToken(token, NOW, "another-secret-for-photo-links-98765")).toBeNull();
    for (const junk of ["", "abc", null, 42, `${token}x`, "../../etc/passwd"]) expect(readPhotoToken(junk, NOW, SECRET)).toBeNull();
  });

  it("is not made without a signing secret or for a bad id", () => {
    expect(() => issuePhotoToken(1, NOW, "")).toThrow(/not set up/);
    expect(() => issuePhotoToken(0, NOW, SECRET)).toThrow();
    expect(readPhotoToken(issuePhotoToken(1, NOW, SECRET), NOW, "")).toBeNull();
  });
});

describe("photo page contents", () => {
  it("shows only the first name", () => {
    expect(firstNameOf("casey Lark")).toBe("Casey");
    expect(firstNameOf("  ")).toBeNull();
    expect(firstNameOf("123")).toBeNull();
  });

  it("describes the service and extras in plain words", () => {
    expect(serviceOf({ serviceName: "Standard Cleaning", bedrooms: 3, bathrooms: 2 })).toBe("Standard Cleaning, 3 bedrooms and 2 bathrooms");
    expect(serviceOf({ serviceName: "", bedrooms: 1, bathrooms: 1 })).toBe("Home cleaning, 1 bedroom and 1 bathroom");
    expect(extrasOf('["Inside the oven","Inside the fridge"]')).toEqual(["Inside the oven", "Inside the fridge"]);
    expect(extrasOf("Inside cabinets, Laundry")).toEqual(["Inside cabinets", "Laundry"]);
    expect(extrasOf([{ name: "Windows" }])).toEqual(["Windows"]);
    expect(extrasOf(null)).toEqual([]);
  });

  it("puts before photos first, then after, then the rest, and drops anything that isn't a web link", () => {
    const photos = orderPhotos([
      { photoUrl: "https://example.invalid/a1.jpg", thumbnailUrl: null, photoType: "after" },
      { photoUrl: "https://example.invalid/g1.jpg", thumbnailUrl: "https://example.invalid/g1t.jpg", photoType: "general" },
      { photoUrl: "javascript:alert(1)", thumbnailUrl: null, photoType: "before" },
      { photoUrl: "https://example.invalid/b1.jpg", thumbnailUrl: "not a link", photoType: "before" },
    ]);
    expect(photos.map((photo) => [photo.kind, photo.url.slice(-6), photo.thumb])).toEqual([
      ["before", "b1.jpg", null], ["after", "a1.jpg", null], ["general", "g1.jpg", "https://example.invalid/g1t.jpg"],
    ]);
  });

  it("knows a regular customer from a one-time cleaning, like the reminder emails", () => {
    expect(isRecurringVisit(null, "Bi-weekly")).toBe(true);
    expect(isRecurringVisit("one-time", "Bi-weekly")).toBe(false);
    expect(isRecurringVisit(null, "One time")).toBe(false);
  });

  it("gives the New York start time", () => {
    expect(localTimeOf("2026-12-31T13:30:00.000Z")).toBe("08:30");
    expect(localTimeOf(null)).toBeNull();
  });
});

describe("Something's not right", () => {
  it("makes a board card with the customer, team, day, areas and their words", () => {
    const body = recleanCardBody({ customerName: "Casey Lark", date: "2026-12-31", team: "Rita & Jo", areas: ["Kitchen", "Floors"], note: 'Shower glass "still" spotty', photos: 2 });
    expect(body.split("\n")[0]).toBe("⚠️ **Reclean request from the photo page**");
    expect(body).toContain("👤 Customer: Casey Lark");
    expect(body).toContain("🧹 Team: Rita & Jo");
    expect(body).toContain("📍 Where: Kitchen, Floors");
    expect(body).toContain("📷 2 photos from the customer below");
    expect(body).toContain(`"Shower glass 'still' spotty"`);
    expect(recleanCardBody({ customerName: "Nora Fictional", date: "2026-12-31", team: null, areas: [], note: "", photos: 0 })).not.toMatch(/Where|📷|"/);
  });

  it("goes to the renewals board (with low ratings) and wakes no AI teammate", () => {
    expect(CARD_BOARD_HINTS.reclean_request).toBe("renewals");
    const followThrough = readFileSync(new URL("./maya/followThrough.ts", import.meta.url), "utf8");
    expect(followThrough).not.toContain("reclean_request");
  });

  it("takes at most 3 reports an hour per cleaning", () => {
    const recent = new Map<number, number[]>();
    expect([1, 2, 3, 4].map((n) => reportAllowed(9, NOW + n, recent))).toEqual([true, true, true, false]);
    expect(reportAllowed(10, NOW, recent)).toBe(true);
    expect(reportAllowed(9, NOW + 3_600_000 + 10, recent)).toBe(true);
  });
});

const screen = vi.hoisted(() => ({ trpc: {} as Record<string, unknown> }));
vi.mock("@/lib/trpc", () => screen);
vi.mock("wouter", () => ({ useParams: () => ({ token: "t".repeat(32) }) }));
function pageData(signoff: Record<string, unknown> | null) {
  const svg = "data:image/svg+xml;utf8,x";
  return {
    firstName: "Casey", date: "2026-12-31", time: "08:30", team: "Rita & Jo", service: "Standard Cleaning, 2 bedrooms and 1 bathroom", extras: [],
    photos: [{ url: svg, thumb: null, kind: "before" }, { url: svg, thumb: null, kind: "after" }],
    arrivedAt: Date.parse("2026-12-31T13:30:00Z"), finishedAt: Date.parse("2026-12-31T16:00:00Z"), signoff,
    recurring: true, frequency: "Bi-weekly", nextVisit: { date: "2027-01-14", time: "08:30" },
    reviewUrl: "#review", officePhone: "202-000-0000", officeSms: "sms:+12020000000",
  };
}
async function renderPage(signoff: Record<string, unknown> | null) {
  const mutation = () => ({ mutate: () => undefined, isPending: false });
  screen.trpc.photoPage = { get: { useQuery: () => ({ data: pageData(signoff), isSuccess: true, isError: false }) }, report: { useMutation: mutation }, openMyHome: { useMutation: mutation } };
  const React = await import("react");
  const { createElement } = React;
  (globalThis as Record<string, unknown>).React = React; // the page uses the app build's automatic JSX runtime
  const { renderToString } = await import("react-dom/server");
  const { default: PhotoPage } = await import("../client/src/pages/PhotoPage");
  return renderToString(createElement(PhotoPage)).replace(/<!-- -->/g, "").replace(/&#x27;/g, "'");
}
describe("photo page screen helpers", () => {
  it("formats times, the visit rhythm and team faces", async () => {
    const { time12, everyLabel, initialsOf, shownPhoto, longDate } = await import("../client/src/pages/PhotoPage");
    expect(time12("08:30")).toBe("8:30 AM");
    expect(time12("13:05")).toBe("1:05 PM");
    expect(time12(null)).toBeNull();
    expect(everyLabel("Bi-weekly")).toBe("every 2 weeks");
    expect(everyLabel("Weekly")).toBe("every week");
    expect(initialsOf("Rita & Jo")).toEqual(["R", "J"]);
    expect(longDate("2026-12-31")).toBe("Thursday, December 31");
    expect(shownPhoto("https://pub-test.r2.dev/a.jpg")).toBe(`/api/media-proxy?url=${encodeURIComponent("https://pub-test.r2.dev/a.jpg")}`);
    expect(shownPhoto("https://example.invalid/a.jpg")).toBe("https://example.invalid/a.jpg");
  });

  it("says It's great (owner's wording) and the drawer button copies this site's photo page address", async () => {
    const page = readFileSync(new URL("../client/src/pages/PhotoPage.tsx", import.meta.url), "utf8");
    expect(page).toContain("It's great");
    expect(page).not.toContain("It's perfect");
    const drawer = readFileSync(new URL("../client/src/pages/BookingsCRMExactLive.tsx", import.meta.url), "utf8");
    expect(drawer).toContain("trpc.leadflowJobs.staffPhotoPageLink.useMutation()");
    expect(drawer).toContain('/photos/${token}`;');
    expect(drawer).toContain("window.location.origin");
    expect(drawer).toContain("(model.staffPhotosQuery.data?.length ?? 0) > 0 && <PhotoPageLinkButton bookingKey={model.activePhotoBookingKey} />");
  });

  it("does not ask How did we do? again when the customer signed off that it's great; still offers the review and a way to report", async () => {
    const at = Date.parse("2026-12-31T16:05:00Z");
    const great = await renderPage({ signatureUrl: null, response: "great", note: null, notHome: false, at });
    expect(great).not.toContain("How did we do?");
    expect(great).toContain("Glad you loved it, Casey.");
    expect(great).toContain("Leave a Google review");
    expect(great).toContain("tell us here");
    expect(great).toContain("24-hour re-clean promise");
    for (const signoff of [null, { signatureUrl: null, response: "touchup", note: null, notHome: false, at }, { signatureUrl: null, response: null, note: null, notHome: true, at }, { signatureUrl: null, response: "great", note: null, notHome: true, at }]) {
      const html = await renderPage(signoff);
      expect(html).toContain("How did we do?");
      expect(html).toContain("It's great");
      expect(html).not.toContain("Glad you loved it");
    }
  });

  it("shows simple Before / After tabs, one large photo and tappable thumbnails; no slider or swipe strip", async () => {
    const html = await renderPage(null);
    expect(html).toContain('role="tablist"');
    expect(html).toMatch(/role="tab"[^>]*>Before<small>1<\/small>/);
    expect(html).toMatch(/aria-selected="true"[^>]*>After<small>1<\/small>/);
    expect(html).toContain('class="mibp-main"');
    expect(html).toContain("Tap a photo to see it full size.");
    expect(html).not.toContain('role="slider"');
    const source = readFileSync(new URL("../client/src/pages/PhotoPage.tsx", import.meta.url), "utf8");
    expect(source).not.toContain("BeforeAfter");
    expect(source).not.toContain("Carousel");
    const { durationLabel } = await import("../client/src/pages/PhotoPage");
    expect(durationLabel(0, 153 * 60_000)).toBe("2 h 33 min");
    expect(durationLabel(0, 45 * 60_000)).toBe("45 min");
    expect(durationLabel(0, 120 * 60_000)).toBe("2 h");
    expect(durationLabel(5, 1)).toBeNull();
    expect(durationLabel(null, 1)).toBeNull();
  });

  it("has a real desktop layout (wide, two columns) and keeps the phone layout single-column", () => {
    const css = readFileSync(new URL("../client/src/pages/photo-page.css", import.meta.url), "utf8");
    expect(css).toContain("@media (min-width:960px)");
    expect(css).toContain(".mibp-wrap{max-width:1180px");
    expect(css).toContain("grid-template-columns:minmax(0,1.25fr) minmax(0,1fr)");
  });

  it("uses the homepage look up top: cream with the Washington skyline, stored with the app", () => {
    const css = readFileSync(new URL("../client/src/pages/photo-page.css", import.meta.url), "utf8");
    expect(css).toContain("url(/photo-page-skyline.webp)");
    expect(css).not.toContain("linear-gradient(165deg,#c56a48");
    const image = readFileSync(new URL("../client/public/photo-page-skyline.webp", import.meta.url));
    expect(image.subarray(0, 4).toString()).toBe("RIFF");
    expect(image.subarray(8, 12).toString()).toBe("WEBP");
  });

  it("switches photos instantly: every photo is kept on the page and moves are not animated", () => {
    const source = readFileSync(new URL("../client/src/pages/PhotoPage.tsx", import.meta.url), "utf8");
    expect(source).toContain('className={photo === main ? "on" : undefined}');
    expect(source).not.toContain('behavior: reducedMotion() ? "auto" : "smooth"');
    expect(source).not.toContain('loading="lazy"');
  });

  it("keeps board watchers off the public page so it never sends customers to sign in", () => {
    const app = readFileSync(new URL("../client/src/App.tsx", import.meta.url), "utf8");
    expect(app).toContain('path={"/photos/:token"}');
    expect(app.match(/location\.startsWith\("\/photos\/"\)/g)?.length).toBe(2);
  });
});

describe("the reclean card's line on the board", () => {
  it("is Maya asking someone to call the customer today, with the card kept underneath", async () => {
    const { systemIntro } = await import("../client/src/baseboard/systemIntro");
    const body = recleanCardBody({ customerName: "Casey Lark", date: "2026-12-31", team: "Rita & Jo", areas: ["Kitchen"], note: "", photos: 0 });
    const intro = systemIntro({ quickAction: "reclean_request", body, metadata: JSON.stringify({ leadflowJobId: 1, source: "photo_page" }), from: "📸 Photo page" } as never);
    expect(intro?.persona).toBe("maya");
    expect(intro?.line).toContain("Casey looked at their cleaning photos");
    expect(intro?.keepBody).toBe(true);
  });
});
