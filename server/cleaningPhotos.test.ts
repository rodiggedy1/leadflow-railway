/**
 * Before/after photos on agent posts (owner-approved 2026-12-23). Offline, invented people and 555 numbers, fakes only:
 * no database, no AI, nothing sent. Checks the cleaning_photos lookup (by phone, date or jobId; most recent cleaning with
 * photos), the photo pick (fair before/after share, 12 at most), that attach_photos puts only database links under the
 * teammate's own reply, and that neither tool writes anything or records an action.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { createMayaTools } from "./maya/tools";
import { BOARD_TEAM_ROSTER } from "../shared/boardTeams";
import { READ_TOOL_PAGES } from "./maya/pageAccess";
import { cleaningPhotosLookup, MAX_CLEANING_PHOTOS, photosForReply, pickPhotos } from "./maya/cleaningPhotos";

const NOW = Date.parse("2026-12-23T17:00:00Z"); // Wed Dec 23, 12:00 PM New York
const TODAY = "2026-12-23";
const message = { id: 700, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Jo Park", authorRole: "office", body: "hi",
  quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) };
const noWrites = { insert: () => { throw new Error("no writes"); }, update: () => { throw new Error("no writes"); }, delete: () => { throw new Error("no writes"); },
  execute: () => { throw new Error("no raw SQL in this test"); } };
/** Answers each select with the next queued result, whatever the chain. */
const queuedDb = (results: unknown[][]) => {
  const queue = [...results];
  const chain = (): any => {
    const result = queue.shift() ?? [];
    const step: any = new Proxy(() => step, { get: (_target, key) => key === "then" ? (resolve: (value: unknown) => void) => resolve(result) : () => step });
    return step;
  };
  return { ...noWrites, select: () => chain(), selects: () => results.length - queue.length };
};
const toolsFor = (channel: string, db: unknown) => createMayaTools(db, { ...message, channel }, { nowMs: () => NOW,
  teammate: channel === "command" ? { name: "Maya", channel, place: "Command Chat" } : { name: BOARD_TEAM_ROSTER[channel]!.team[0]!.name, channel, place: "a board" } });

const job = (id: number, jobDate: string, extra: Record<string, unknown> = {}) => ({ id, customerName: "Dana Whitfield", jobDate,
  serviceDateTime: `${jobDate}T09:00:00`, teamName: "Team Ivy", bookingStatus: "scheduled", ...extra });
const photo = (id: number, leadflowJobId: number, photoType: string | null, url = `https://media.example.test/p${id}.jpg`) =>
  ({ id, leadflowJobId, photoUrl: url, thumbnailUrl: `https://media.example.test/t${id}.jpg`, photoType });

describe("cleaning_photos: the lookup", () => {
  it("with no date, picks the most recent cleaning that has photos and names the others", async () => {
    const db = queuedDb([[job(30, "2026-12-22"), job(20, "2026-12-08"), job(10, "2026-11-24")],
      [photo(1, 20, "before"), photo(2, 20, "after"), photo(3, 20, "after"), photo(4, 10, "general")]]);
    const out: any = await cleaningPhotosLookup(db, { phone: "+15555550142" }, TODAY);
    expect(out.cleaning).toEqual({ jobId: 20, customer: "Dana Whitfield", date: "2026-12-08", time: "9:00 AM", team: "Team Ivy", status: "scheduled",
      photos: { before: 1, after: 2, other: 0 } });
    expect(out.otherCleaningsWithPhotos).toEqual([{ jobId: 10, date: "2026-11-24" }]);
    expect(out.next).toMatch(/attach_photos/);
    expect(db.selects()).toBe(2);
  });
  it("looks through all of the customer's cleanings and names every other one with photos (owner, 2026-12-27: \"Remove the caps that hide data\")", async () => {
    const jobs = Array.from({ length: 60 }, (_, i) => job(100 - i, `2026-${String(12 - Math.floor(i / 28)).padStart(2, "0")}-${String(28 - (i % 28)).padStart(2, "0")}`));
    const out: any = await cleaningPhotosLookup(queuedDb([jobs, jobs.map((one, i) => photo(i + 1, one.id, "before"))]), { phone: "5555550142" }, TODAY);
    expect(out.cleaning.jobId).toBe(100);
    expect(out.otherCleaningsWithPhotos).toHaveLength(59);
  });
  it("says plainly when the team uploaded no photos", async () => {
    const out: any = await cleaningPhotosLookup(queuedDb([[job(30, "2026-12-22")], []]), { phone: "5555550142", date: "2026-12-22" }, TODAY);
    expect(out.cleaning.jobId).toBe(30);
    expect(out.cleaning.photos).toEqual({ before: 0, after: 0, other: 0 });
    expect(out.note).toMatch(/didn't upload photos/);
  });
  it("finds a cleaning by jobId, and gives clear errors", async () => {
    const out: any = await cleaningPhotosLookup(queuedDb([[job(77, "2026-12-01")], [photo(9, 77, "before")]]), { phone: null, jobId: 77 }, TODAY);
    expect(out.cleaning.jobId).toBe(77);
    expect(await cleaningPhotosLookup(queuedDb([[]]), { phone: null, jobId: 5 }, TODAY)).toEqual({ error: "There's no cleaning with that jobId." });
    expect(await cleaningPhotosLookup(queuedDb([]), { phone: null }, TODAY)).toEqual({ error: "Give the customer's phone, or a cleaning's jobId." });
    expect(await cleaningPhotosLookup(queuedDb([]), { phone: "5555550142", date: "Dec 8" }, TODAY)).toEqual({ error: "Give the date as YYYY-MM-DD." });
    expect(await cleaningPhotosLookup(queuedDb([[]]), { phone: "5555550142", date: "2026-12-08" }, TODAY)).toEqual({ error: "No cleaning for this phone on 2026-12-08." });
  });
  it("skips photo rows without a web link", async () => {
    const out: any = await cleaningPhotosLookup(queuedDb([[job(20, "2026-12-08")], [photo(1, 20, "before", "javascript:alert(1)"), photo(2, 20, "after")]]),
      { phone: "5555550142" }, TODAY);
    expect(out.cleaning.photos).toEqual({ before: 0, after: 1, other: 0 });
  });
});

describe("the photo pick", () => {
  const rows = [...Array.from({ length: 10 }, (_, i) => photo(i + 1, 1, "before")), photo(20, 1, "after"), photo(21, 1, "after"), photo(30, 1, "general")];
  it("shares before and after fairly, 12 at most, and leaves out unmarked photos", () => {
    const picked = pickPhotos(rows, "before_and_after");
    expect(picked).toHaveLength(MAX_CLEANING_PHOTOS);
    expect(picked.filter((p) => p.photoType === "after").map((p) => p.id)).toEqual([20, 21]);
    expect(picked.filter((p) => p.photoType === "before")).toHaveLength(10);
    expect(picked.some((p) => p.photoType === "general")).toBe(false);
  });
  it("all includes unmarked photos; before or after alone gives just that side", () => {
    expect(pickPhotos(rows, "all").some((p) => p.photoType === "general")).toBe(true);
    expect(pickPhotos(rows, "all")).toHaveLength(MAX_CLEANING_PHOTOS);
    expect(pickPhotos(rows, "after").map((p) => p.id)).toEqual([20, 21]);
    expect(pickPhotos(rows, "before")).toHaveLength(10);
  });
});

describe("attach_photos: what goes under the reply", () => {
  it("builds the card from database links only", async () => {
    const out = await photosForReply(queuedDb([[job(20, "2026-12-08")], [photo(1, 20, "before"), photo(2, 20, "after")]]), { jobId: 20 });
    expect(out).toEqual({ photos: { jobId: 20, customer: "Dana Whitfield", date: "2026-12-08", time: "9:00 AM", team: "Team Ivy", photos: [
      { url: "https://media.example.test/p1.jpg", thumb: "https://media.example.test/t1.jpg", kind: "before" },
      { url: "https://media.example.test/p2.jpg", thumb: "https://media.example.test/t2.jpg", kind: "after" }] } });
  });
  it("refuses a missing cleaning, or one with no photos of that kind", async () => {
    expect(await photosForReply(queuedDb([]), { jobId: "x" })).toEqual({ error: "Give the cleaning's jobId from cleaning_photos." });
    expect(await photosForReply(queuedDb([[]]), { jobId: 3 })).toEqual({ error: "There's no cleaning with that jobId." });
    expect(await photosForReply(queuedDb([[job(20, "2026-12-08")], [photo(1, 20, "before")]]), { jobId: 20, which: "after" }))
      .toEqual({ error: "This cleaning has no after photos." });
  });
});

describe("the teammate tools", () => {
  it("every board has both, the lookup is mapped to Bookings, and both are read-only", async () => {
    for (const channel of ["command", ...Object.keys(BOARD_TEAM_ROSTER)]) {
      const names = (await toolsFor(channel, queuedDb([]))).definitions.map((tool) => tool.name);
      expect(names, channel).toEqual(expect.arrayContaining(["cleaning_photos", "attach_photos"]));
    }
    expect(READ_TOOL_PAGES.cleaning_photos).toBe("bookings");
    expect(readFileSync(join(__dirname, "maya/tools.ts"), "utf8")).toMatch(/const READ_ONLY = \[[^\]]*"cleaning_photos", "attach_photos"\]/);
  });
  it("cleaning_photos reads by phone and records no action", async () => {
    const tools = await toolsFor("command", queuedDb([[job(20, "2026-12-08")], [photo(1, 20, "before")]]));
    const result = await tools.run("cleaning_photos", { phone: "(555) 555-0142" });
    expect(result.action).toBeUndefined();
    expect((result.output as any).cleaning.jobId).toBe(20);
    expect(tools.photos()).toBeNull();
  });
  it("attach_photos puts the set under this reply only, and records no action", async () => {
    const tools = await toolsFor("command", queuedDb([[job(20, "2026-12-08")], [photo(1, 20, "before"), photo(2, 20, "after")]]));
    const result = await tools.run("attach_photos", { jobId: 20 });
    expect(result.action).toBeUndefined();
    expect(result.output).toMatchObject({ attached: true, before: 1, after: 1, other: 0 });
    expect(tools.photos()).toMatchObject({ jobId: 20, customer: "Dana Whitfield", photos: [{ kind: "before" }, { kind: "after" }] });
  });
  it("a failed attach leaves the reply without photos", async () => {
    const tools = await toolsFor("command", queuedDb([[]]));
    expect((await tools.run("attach_photos", { jobId: 99 })).output).toEqual({ error: "There's no cleaning with that jobId." });
    expect(tools.photos()).toBeNull();
  });
  it("the reply carries the photos in its metadata, and the files never write or send", () => {
    const chat = readFileSync(join(__dirname, "maya/chat.ts"), "utf8");
    expect(chat).toMatch(/if \(options\.photos\) metadata\.cleaningPhotos = options\.photos;/);
    expect(chat.match(/photos: tools\.photos\?\.\(\) \?\? null/g)).toHaveLength(2);
    const source = readFileSync(join(__dirname, "maya/cleaningPhotos.ts"), "utf8");
    expect(source).not.toMatch(/\.(insert|update|delete)\(|sendSms|sendMms|\.send\(|fetch\(/);
  });
});

describe("the board card (screen)", async () => {
  const { cleaningPhotosFromMetadata, cleaningDateLabel } = await import("../client/src/baseboard/CleaningPhotos");
  const set = (photos: unknown[]) => JSON.stringify({ cleaningPhotos: { customer: "Dana Whitfield", date: "2026-12-08", time: "9:00 AM", team: "Team Ivy", photos } });
  it("reads the photos from the post, keeping only web links and 12 at most", () => {
    expect(cleaningPhotosFromMetadata(null)).toBeNull();
    expect(cleaningPhotosFromMetadata("{not json")).toBeNull();
    expect(cleaningPhotosFromMetadata(set([]))).toBeNull();
    expect(cleaningPhotosFromMetadata(set([{ url: "javascript:alert(1)", kind: "before" }]))).toBeNull();
    const many = Array.from({ length: 20 }, (_, i) => ({ url: `https://media.example.test/p${i}.jpg`, thumb: null, kind: i % 2 ? "after" : "before" }));
    expect(cleaningPhotosFromMetadata(set(many))!.photos).toHaveLength(MAX_CLEANING_PHOTOS);
    expect(cleaningDateLabel("2026-12-08")).toBe("Tue, Dec 8");
  });
  it("labels Before and After, opens a full-screen viewer with side by side and a slider, and stays in its own styles", () => {
    const card = readFileSync(join(__dirname, "../client/src/baseboard/CleaningPhotos.tsx"), "utf8");
    for (const text of ["Before</span>", "After</span>", "Compare side by side", "Slider", "createPortal(", "Escape"]) expect(card, text).toContain(text);
    expect(card).toContain('import "./cleaning-photos.css"');
    const css = readFileSync(join(__dirname, "../client/src/baseboard/cleaning-photos.css"), "utf8");
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, "").match(/(^|})\s*([^{}@]+)\{/g)!.map((rule) => rule.replace(/^}?\s*/, "").replace(/\{$/, "").trim());
    for (const selector of selectors) for (const part of selector.split(",")) expect(part.trim(), part).toMatch(/\.bb-cphotos|^(from|to|\d+%)$/);
  });
  it("is shown under agent posts on boards and in threads", () => {
    const page = readFileSync(join(__dirname, "../client/src/pages/CommandChatExactLive.tsx"), "utf8");
    expect(page).toContain('{agent && <AgentCleaningPhotos metadata={metadata} />}');
    expect(page.match(/<MessageCards id=\{(message|entry)\.id\}/g)).toHaveLength(2); // the feed and threads
  });
});
