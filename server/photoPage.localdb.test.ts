// The customer's photo page (owner-approved 2026-12-31) on a local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1).
// Invented customers only. Storage and live updates are stand-ins; nothing is sent anywhere.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { cleanerPortalJobPhotos, cleanerPortalJobProgress, cleanerPortalJobSignoffs, customerPortalHandoffTokens, leadflowJobs, opsChatMessages } from "../drizzle/schema";

vi.mock("./db", () => ({ getDb: async () => (globalThis as { __photoDb?: unknown }).__photoDb ?? null }));
vi.mock("./storage", () => ({ storagePut: vi.fn(async (key: string) => ({ key, url: `https://pub-test.r2.dev/${key}` })) }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
const day = (days: number) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

async function job(values: Partial<typeof leadflowJobs.$inferInsert>) {
  const [result]: any = await db.insert(leadflowJobs).values({ origin: "leadflow", jobDate: day(-1), customerName: "Casey Lark", customerPhone: "+13025550101",
    customerEmail: "casey@example.invalid", bookingStatus: "completed", serviceName: "Standard Cleaning", bedrooms: 3, bathrooms: 2, frequency: "Bi-weekly",
    teamName: "Rita & Jo", serviceDateTime: `${day(-1)}T13:30:00.000Z`, jobAddress: "1 Invented Way, Columbia, MD", customerNotes: "Door code 1234 (test)",
    extras: JSON.stringify(["Inside the oven", "Inside the fridge"]), ...values } as never);
  return Number(result.insertId);
}
async function caller() {
  const { ENV } = await import("./_core/env");
  ENV.cookieSecret = "local-test-secret-for-photo-links-0123456789";
  const { photoPageRouter, issuePhotoToken } = await import("./photoPage");
  return { api: photoPageRouter.createCaller({} as never), token: (id: number) => issuePhotoToken(id, Date.now()) };
}

run("Photo page on a local database", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    (globalThis as { __photoDb?: unknown }).__photoDb = db;
    for (const table of ["leadflow_jobs", "cleaner_portal_job_photos", "cleaner_portal_job_progress", "cleaner_portal_job_signoffs", "ops_chat_messages", "customer_portal_handoff_tokens", "customer_portal_accounts"])
      await pool.query(`DELETE FROM \`${table}\``);
  });
  afterAll(async () => { await pool?.end(); });

  it("shows a regular customer's photos, team, sign-off and next visit, without private details, and writes nothing", async () => {
    const { api, token } = await caller();
    const done = await job({});
    const next = await job({ jobDate: day(13), bookingStatus: "scheduled", serviceDateTime: `${day(13)}T13:30:00.000Z` });
    await job({ jobDate: day(6), bookingStatus: "cancelled" }); // a cancelled visit is never "next"
    await job({ jobDate: day(3), customerPhone: "+13025550199", customerName: "Nora Fictional", bookingStatus: "scheduled" }); // someone else's
    const now = new Date();
    await db.insert(cleanerPortalJobPhotos).values([
      { leadflowJobId: done, cleanerProfileId: 1, photoUrl: "https://pub-test.r2.dev/a.jpg", photoKey: "a", photoType: "after", createdAt: now },
      { leadflowJobId: done, cleanerProfileId: 1, photoUrl: "https://pub-test.r2.dev/b.jpg", photoKey: "b", photoType: "before", createdAt: now },
      { leadflowJobId: next, cleanerProfileId: 1, photoUrl: "https://pub-test.r2.dev/other.jpg", photoKey: "o", photoType: "before", createdAt: now },
    ] as never);
    await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: done, cleanerProfileId: 1, teamId: 1, jobStatus: "completed", arrivedAt: new Date(Date.now() - 4 * 3_600_000), createdAt: now, updatedAt: now } as never);
    await db.insert(cleanerPortalJobSignoffs).values({ leadflowJobId: done, cleanerProfileId: 1, teamId: 1, customerResponse: "great", customerNotes: "Looks wonderful (test)", customerNotHome: false, signedOffAt: now, createdAt: now, updatedAt: now } as never);
    const before = (await pool.query("SELECT COUNT(*) AS n FROM customer_portal_handoff_tokens"))[0] as any;

    const page = await api.get({ token: token(done) });
    expect(page.firstName).toBe("Casey");
    expect(page.team).toBe("Rita & Jo");
    expect(page.time).toBe("08:30");
    expect(page.service).toBe("Standard Cleaning, 3 bedrooms and 2 bathrooms");
    expect(page.extras).toEqual(["Inside the oven", "Inside the fridge"]);
    expect(page.photos.map((photo) => photo.kind)).toEqual(["before", "after"]);
    expect(page.signoff).toMatchObject({ response: "great", note: "Looks wonderful (test)", notHome: false });
    expect(page.arrivedAt).toBeGreaterThan(0);
    expect(page.recurring).toBe(true);
    expect(page.nextVisit).toEqual({ date: day(13), time: "08:30" });
    expect(page.reviewUrl).toMatch(/^https:\/\/share\.google\//);
    const shown = JSON.stringify(page);
    for (const hidden of ["Lark", "5550101", "example.invalid", "Invented Way", "Door code", "nextVisitJobId"]) expect(shown).not.toContain(hidden);
    const after = (await pool.query("SELECT COUNT(*) AS n FROM customer_portal_handoff_tokens"))[0] as any;
    expect(Number(after[0].n)).toBe(Number(before[0].n));
  });

  it("offers Book again to a one-time customer with nothing booked", async () => {
    const { api, token } = await caller();
    const once = await job({ customerPhone: "+13025550202", customerName: "Dana Reyes", frequency: "One time" });
    const page = await api.get({ token: token(once) });
    expect(page.recurring).toBe(false);
    expect(page.nextVisit).toBeNull();
    expect(page.photos).toEqual([]);
    expect(page.signoff).toBeNull();
  });

  it("refuses a changed or expired link", async () => {
    const { api } = await caller();
    const { issuePhotoToken } = await import("./photoPage");
    const id = await job({ customerPhone: "+13025550303" });
    await expect(api.get({ token: issuePhotoToken(id, Date.now() - 61 * 86_400_000) })).rejects.toThrow(/expired/);
    await expect(api.get({ token: "A".repeat(32) })).rejects.toThrow(/expired/);
    await expect(api.get({ token: issuePhotoToken(999_999, Date.now()) })).rejects.toThrow(/expired/);
  });

  it("opens My Home signed in at the next visit, or at Book again, only on the tap", async () => {
    const { api, token } = await caller();
    const done = await job({ customerPhone: "+13025550404", customerName: "Jo Park" });
    const next = await job({ customerPhone: "+13025550404", customerName: "Jo Park", jobDate: day(10), bookingStatus: "scheduled" });
    const change = await api.openMyHome({ token: token(done), view: "reschedule" });
    expect(change.url).toMatch(new RegExp(`/customer-portal/handoff\\?access=[^&]+&view=reschedule&visit=${next}$`));
    const calendar = await api.openMyHome({ token: token(done), view: "calendar" });
    expect(calendar.url).toContain(`&view=calendar&visit=${next}`);
    const book = await api.openMyHome({ token: token(done), view: "plans" });
    expect(book.url).toMatch(/&view=book$/);
    // One reusable sign-in link for the customer, as the reminder emails use.
    const rows = (await pool.query("SELECT COUNT(*) AS n FROM customer_portal_handoff_tokens WHERE reusable = 1"))[0] as any;
    expect(Number(rows[0].n)).toBe(1);
  });

  it("posts one reclean card on the board with the customer's photos, and stops repeats", async () => {
    const { api, token } = await caller();
    const done = await job({ customerPhone: "+13025550505", customerName: "Robin Vale", teamName: "Rita & Jo" });
    const pixel = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
    await expect(api.report({ token: token(done), areas: [], note: "  ", photos: [] })).rejects.toThrow(/what we should fix/);
    expect(await api.report({ token: token(done), areas: ["Kitchen", "Bathrooms"], note: "Shower glass still spotty (test)", photos: [{ type: "image/jpeg", data: pixel }] })).toEqual({ ok: true });
    const cards = await db.select().from(opsChatMessages).where(eq(opsChatMessages.quickAction, "reclean_request"));
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ channel: "command", authorRole: "system" });
    expect(cards[0].body).toContain("Customer: Robin Vale");
    expect(cards[0].body).toContain("Where: Kitchen, Bathrooms");
    const meta = JSON.parse(cards[0].metadata);
    expect(meta).toMatchObject({ leadflowJobId: done, source: "photo_page", areas: ["Kitchen", "Bathrooms"] });
    expect(meta.cleaningPhotos.photos).toHaveLength(1);
    expect(meta.cleaningPhotos.photos[0].url).toMatch(new RegExp(`^https://pub-test\\.r2\\.dev/photo-page-reports/${done}/`));
    await api.report({ token: token(done), areas: ["Floors"], note: "", photos: [] });
    await api.report({ token: token(done), areas: ["Floors"], note: "", photos: [] });
    await expect(api.report({ token: token(done), areas: ["Floors"], note: "", photos: [] })).rejects.toThrow(/already have your message/);
    // The visit itself is never changed.
    const [row] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, done));
    expect(row.bookingStatus).toBe("completed");
  });

  it("gives staff and AI teammates the link for a cleaning", async () => {
    const { photoPageLinkForTool } = await import("./maya/cleaningPhotos");
    const { readPhotoToken } = await import("./photoPage");
    const id = await job({ customerPhone: "+13025550606" });
    const result = await photoPageLinkForTool(db, { jobId: id }, Date.now());
    if ("error" in result) throw new Error(result.error);
    expect(result.worksForDays).toBe(60);
    expect(readPhotoToken(result.link.split("/photos/")[1], Date.now())).toBe(id);
    expect(await photoPageLinkForTool(db, { jobId: 987_654 }, Date.now())).toEqual({ error: "There's no cleaning with that jobId." });
  });
});
