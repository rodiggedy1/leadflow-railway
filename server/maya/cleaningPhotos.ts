/**
 * Before/after photos from a cleaning (owner-approved 2026-12-23: "i want to be able for agents to post photos", "post before
 * after photos from a claening in boards or in threads"). Two tools for the AI teammates:
 *   cleaning_photos: read-only. Finds a customer's cleaning (by phone, or the cleaning's jobId) and counts the photos the team
 *     uploaded in the team portal for it: the same photos the Booking CRM drawer shows (cleaner_portal_job_photos).
 *   attach_photos: puts up to MAX_CLEANING_PHOTOS of that cleaning's photos under the teammate's own reply (metadata
 *     cleaningPhotos), where the board shows them as a Before/After card. The links always come from the database, never
 *     from the AI. Nothing is sent to anyone outside LeadFlow, and no record changes. No database change.
 */
import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { startTime } from "./pageReaders";

type Db = any;
export type PhotoKind = "before" | "after" | "general";
export type CleaningPhotosMetadata = { jobId: number; customer: string; date: string; time: string | null; team: string | null;
  photos: Array<{ url: string; thumb: string | null; kind: PhotoKind }> };

/** The most photos one reply carries (the card shows the same limit). */
export const MAX_CLEANING_PHOTOS = 12;

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`));
const kindOf = (value: unknown): PhotoKind => value === "before" || value === "after" ? value : "general";
const isWebLink = (value: unknown): value is string => typeof value === "string" && /^https?:\/\//i.test(value.trim());

export const CLEANING_PHOTOS_TOOL = {
  name: "cleaning_photos",
  description: "The before and after photos the team uploaded in the team portal for a customer's cleaning (the same photos the Booking CRM shows). Give the customer's phone, and a date if they asked about a particular cleaning; with no date you get their most recent cleaning that has photos. Or give a cleaning's jobId from another lookup. You get the cleaning (date, time, team) and how many before, after and other photos it has; then use attach_photos to show them under your reply. Read-only.",
  input_schema: { type: "object", properties: {
    phone: { type: "string", description: "The customer's phone number." },
    date: { type: "string", description: "Optional: the cleaning's date, YYYY-MM-DD New York time." },
    jobId: { type: "integer", description: "Optional: the cleaning's jobId, instead of phone and date." },
  } },
} as const;

export const ATTACH_PHOTOS_TOOL = {
  name: "attach_photos",
  description: `Show a cleaning's photos under your reply, as a Before / After card people can open full screen. Use the jobId from cleaning_photos. Then keep your reply short: whose cleaning, which day, and anything worth pointing out. At most ${MAX_CLEANING_PHOTOS} photos; one cleaning per reply. The photos stay inside LeadFlow (this never sends them to a customer).`,
  input_schema: { type: "object", properties: {
    jobId: { type: "integer", description: "The cleaning's jobId from cleaning_photos." },
    which: { type: "string", enum: ["before_and_after", "before", "after", "all"], description: "Which photos. Left out: before_and_after. all also includes photos marked neither before nor after." },
  }, required: ["jobId"] },
} as const;

/** The customer's photo page (owner-approved 2026-12-31): a link staff send the customer themselves. Signed, not stored. */
export const PHOTO_PAGE_LINK_TOOL = {
  name: "photo_page_link",
  description: "A link to a page made for the customer: this cleaning's before and after photos, the team and sign-off, their next visit (or Book again) and a private way to tell us if something isn't right. Use it when someone asks for a photo link or a page to send a customer after a cleaning. Give the cleaning's jobId from cleaning_photos. Put the link in your reply for the person who asked; never text or email it to the customer yourself. It works for 60 days. Read-only.",
  input_schema: { type: "object", properties: {
    jobId: { type: "integer", description: "The cleaning's jobId from cleaning_photos." },
  }, required: ["jobId"] },
} as const;

/** photo_page_link: the link, or an error for the AI. */
export async function photoPageLinkForTool(db: Db, input: { jobId?: unknown }, nowMs: number): Promise<{ link: string; worksForDays: number; photos: number } | { error: string }> {
  const jobId = Number(input.jobId);
  if (!Number.isSafeInteger(jobId) || jobId <= 0) return { error: "Give the cleaning's jobId from cleaning_photos." };
  const { leadflowJobs, jobFields } = await tables();
  const [job]: JobRow[] = await db.select(jobFields).from(leadflowJobs).where(eq(leadflowJobs.id, jobId)).limit(1);
  if (!job) return { error: "There's no cleaning with that jobId." };
  const { photoPageLinkFor } = await import("../photoPage");
  const link = photoPageLinkFor(jobId, nowMs);
  return { link: link.url, worksForDays: link.expiresDays, photos: (await photosFor(db, [jobId])).length };
}

type JobRow = { id: number; customerName: string; jobDate: string; serviceDateTime: string | null; teamName: string | null; bookingStatus: string | null };
type PhotoRow = { id: number; leadflowJobId: number; photoUrl: string; thumbnailUrl: string | null; photoType: string | null };

/** The tables, loaded when a lookup runs (like the other teammate tools). */
const tables = async () => {
  const { cleanerPortalJobPhotos, leadflowJobs } = await import("../../drizzle/schema");
  return { cleanerPortalJobPhotos, leadflowJobs,
    jobFields: { id: leadflowJobs.id, customerName: leadflowJobs.customerName, jobDate: leadflowJobs.jobDate, serviceDateTime: leadflowJobs.serviceDateTime,
      teamName: leadflowJobs.teamName, bookingStatus: leadflowJobs.bookingStatus },
    photoFields: { id: cleanerPortalJobPhotos.id, leadflowJobId: cleanerPortalJobPhotos.leadflowJobId, photoUrl: cleanerPortalJobPhotos.photoUrl,
      thumbnailUrl: cleanerPortalJobPhotos.thumbnailUrl, photoType: cleanerPortalJobPhotos.photoType } };
};

async function photosFor(db: Db, jobIds: number[]): Promise<PhotoRow[]> {
  if (!jobIds.length) return [];
  const { cleanerPortalJobPhotos, photoFields } = await tables();
  const rows: PhotoRow[] = await db.select(photoFields).from(cleanerPortalJobPhotos).where(inArray(cleanerPortalJobPhotos.leadflowJobId, jobIds))
    .orderBy(asc(cleanerPortalJobPhotos.createdAt), asc(cleanerPortalJobPhotos.id));
  return rows.filter((row) => isWebLink(row.photoUrl));
}

const counts = (photos: PhotoRow[]) => ({ before: photos.filter((p) => kindOf(p.photoType) === "before").length,
  after: photos.filter((p) => kindOf(p.photoType) === "after").length, other: photos.filter((p) => kindOf(p.photoType) === "general").length });
const describe = (job: JobRow, photos: PhotoRow[]) => ({ jobId: job.id, customer: job.customerName, date: job.jobDate, time: startTime(job), team: job.teamName?.trim() || null,
  status: job.bookingStatus ?? null, photos: counts(photos) });

/** cleaning_photos: the cleaning and its photo counts. phone is already normalized (or null). */
export async function cleaningPhotosLookup(db: Db, input: { phone: string | null; date?: unknown; jobId?: unknown }, today: string) {
  const jobId = Number(input.jobId);
  const date = text(input.date);
  if (date && !isDay(date)) return { error: "Give the date as YYYY-MM-DD." };
  const { leadflowJobs, jobFields } = await tables();
  let jobs: JobRow[];
  if (Number.isSafeInteger(jobId) && jobId > 0) {
    jobs = await db.select(jobFields).from(leadflowJobs).where(eq(leadflowJobs.id, jobId)).limit(1);
    if (!jobs.length) return { error: "There's no cleaning with that jobId." };
  } else {
    const ten = (input.phone ?? "").replace(/\D/g, "").slice(-10);
    if (ten.length !== 10) return { error: "Give the customer's phone, or a cleaning's jobId." };
    jobs = await db.select(jobFields).from(leadflowJobs)
      .where(and(sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${ten}`, date ? eq(leadflowJobs.jobDate, date) : lte(leadflowJobs.jobDate, today)))
      .orderBy(desc(leadflowJobs.jobDate), desc(leadflowJobs.id));
    if (!jobs.length) return { error: date ? `No cleaning for this phone on ${date}.` : "No cleanings for this phone in LeadFlow yet." };
  }
  const photos = await photosFor(db, jobs.map((job) => job.id));
  const withPhotos = jobs.filter((job) => photos.some((photo) => photo.leadflowJobId === job.id));
  if (!withPhotos.length) {
    return { cleaning: describe(jobs[0], []), note: jobs.length > 1 ? "The team didn't upload photos for any of these cleanings in the team portal." : "The team didn't upload photos for this cleaning in the team portal." };
  }
  const chosen = withPhotos[0];
  return {
    cleaning: describe(chosen, photos.filter((photo) => photo.leadflowJobId === chosen.id)),
    // Owner, 2026-12-27: "Remove the caps that hide data" — every row: all of the customer's cleanings with photos.
    ...(withPhotos.length > 1 ? { otherCleaningsWithPhotos: withPhotos.slice(1).map((job) => ({ jobId: job.id, date: job.jobDate })) } : {}),
    next: "To show them, call attach_photos with this jobId.",
  };
}

/** Picks the photos for the card: before and after shared fairly when both are asked for, oldest first within each kind. */
export function pickPhotos(photos: PhotoRow[], which: string, max = MAX_CLEANING_PHOTOS): PhotoRow[] {
  const of = (kind: PhotoKind) => photos.filter((photo) => kindOf(photo.photoType) === kind);
  if (which === "before") return of("before").slice(0, max);
  if (which === "after") return of("after").slice(0, max);
  const lists = which === "all" ? [of("before"), of("after"), of("general")] : [of("before"), of("after")];
  const taken = lists.map(() => 0);
  let total = 0;
  // One from each list in turn until the limit, so a cleaning with 20 before photos still shows its after photos.
  while (total < max && lists.some((list, at) => taken[at] < list.length)) {
    for (let at = 0; at < lists.length && total < max; at++) if (taken[at] < lists[at].length) { taken[at]++; total++; }
  }
  return lists.flatMap((list, at) => list.slice(0, taken[at]));
}

/** attach_photos: the card's data for the reply's metadata, or an error for the AI. */
export async function photosForReply(db: Db, input: { jobId?: unknown; which?: unknown }): Promise<{ photos: CleaningPhotosMetadata } | { error: string }> {
  const jobId = Number(input.jobId);
  if (!Number.isSafeInteger(jobId) || jobId <= 0) return { error: "Give the cleaning's jobId from cleaning_photos." };
  const which = ["before", "after", "all"].includes(text(input.which)) ? text(input.which) : "before_and_after";
  const { leadflowJobs, jobFields } = await tables();
  const [job]: JobRow[] = await db.select(jobFields).from(leadflowJobs).where(eq(leadflowJobs.id, jobId)).limit(1);
  if (!job) return { error: "There's no cleaning with that jobId." };
  const picked = pickPhotos(await photosFor(db, [jobId]), which);
  if (!picked.length) return { error: which === "before" || which === "after" ? `This cleaning has no ${which} photos.` : "This cleaning has no photos from the team portal." };
  return { photos: { jobId, customer: job.customerName, date: job.jobDate, time: startTime(job), team: job.teamName?.trim() || null,
    photos: picked.map((photo) => ({ url: photo.photoUrl.trim(), thumb: isWebLink(photo.thumbnailUrl) ? photo.thumbnailUrl.trim() : null, kind: kindOf(photo.photoType) })) } };
}
