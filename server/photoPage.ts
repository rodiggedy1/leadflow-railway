/**
 * The customer's photo page (owner-approved 2026-12-31: "need a page to send before after photos to a client after the
 * booking … mobile friendly … when i ask for photos it generates a link that i can send to the client").
 *
 * A link (/photos/<token>) staff copy from the Booking CRM drawer, or an AI teammate gives them (photo_page_link). The page
 * shows that cleaning's before/after photos from the team portal, the team, arrival and sign-off, the customer's next visit
 * (Change or skip / Add to calendar through My Home) or Book again, a Google review link and a private "Something's not
 * right" form that posts a card on the board.
 *
 * The token is signed, not stored: the cleaning's id and an expiry (60 days), with an HMAC from the login-signing secret
 * under its own label. No database change. Reading the page writes nothing; My Home's sign-in link is made only when the
 * customer taps a My Home button (the same reusable link the reminder emails use). Nothing is ever sent to the customer.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { ENV } from "./_core/env";
import { publicProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { isRecurringBookingFrequency } from "../shared/bookingReschedule";
import { MIB_OFFICE_PHONE, MIB_OFFICE_SMS_LINK } from "../shared/customerReminderCalendar";

type Db = any;
export const PHOTO_PAGE_DAYS = 60;
const DAY_MS = 86_400_000;
export const PHOTO_PAGE_BASE_URL = "https://quote.maidinblack.com/photos/";
/** The "It's great" button's review link: the one My Home's review step uses (customerPortalReviewRouter). */
export const PHOTO_PAGE_REVIEW_URL = "https://share.google/Tm468dywmXkUnBQBL";
const INACTIVE_VISIT = ["completed", "cancelled", "canceled", "rescheduled", "missing_from_launch27"];
const CLOSED_BOOKING = new Set(["cancelled", "canceled", "expired"]);
const TIME_ZONE = "America/New_York";

// ─── The link ────────────────────────────────────────────────────────────────────────────────────────────────
function signingKey(secret = ENV.cookieSecret): Buffer | null {
  return secret ? createHmac("sha256", secret).update("leadflow:customer-photo-page:token-key:v1").digest() : null;
}
const mac = (key: Buffer, body: Buffer) => createHmac("sha256", key).update(body).digest().subarray(0, 16);

/** A link token: the cleaning's id and the expiry (seconds), then 16 bytes of signature. 32 characters. */
export function issuePhotoToken(jobId: number, nowMs: number, secret = ENV.cookieSecret): string {
  const key = signingKey(secret);
  if (!key) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Photo links are not set up on this server." });
  if (!Number.isSafeInteger(jobId) || jobId < 1 || jobId > 0xffffffff) throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid cleaning." });
  const body = Buffer.alloc(8);
  body.writeUInt32BE(jobId, 0);
  body.writeUInt32BE(Math.floor((nowMs + PHOTO_PAGE_DAYS * DAY_MS) / 1000), 4);
  return Buffer.concat([body, mac(key, body)]).toString("base64url");
}

/** The cleaning's id, or null when the token is not ours, was changed, or has expired. */
export function readPhotoToken(token: unknown, nowMs: number, secret = ENV.cookieSecret): number | null {
  const key = signingKey(secret);
  if (!key || typeof token !== "string" || !/^[A-Za-z0-9_-]{32}$/.test(token)) return null;
  const bytes = Buffer.from(token, "base64url");
  if (bytes.length !== 24 || bytes.toString("base64url") !== token) return null;
  const body = bytes.subarray(0, 8);
  if (!timingSafeEqual(bytes.subarray(8), mac(key, body))) return null;
  const jobId = body.readUInt32BE(0);
  return jobId > 0 && body.readUInt32BE(4) * 1000 > nowMs ? jobId : null;
}

export const photoPageUrl = (token: string, base = PHOTO_PAGE_BASE_URL) => `${base}${token}`;

// ─── The page ────────────────────────────────────────────────────────────────────────────────────────────────
export type PhotoPageKind = "before" | "after" | "general";
export type PhotoPageData = {
  firstName: string | null; date: string; time: string | null; team: string | null; service: string; extras: string[];
  photos: Array<{ url: string; thumb: string | null; kind: PhotoPageKind }>;
  arrivedAt: number | null; finishedAt: number | null;
  signoff: { signatureUrl: string | null; response: string | null; note: string | null; notHome: boolean; at: number } | null;
  recurring: boolean; frequency: string | null;
  nextVisit: { date: string; time: string | null } | null;
  reviewUrl: string; officePhone: string; officeSms: string;
};

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const isWebLink = (value: unknown): value is string => typeof value === "string" && /^https?:\/\//i.test(value.trim());
const kindOf = (value: unknown): PhotoPageKind => value === "before" || value === "after" ? value : "general";
const ms = (value: unknown) => { if (!value) return null; const at = value instanceof Date ? value.getTime() : Date.parse(String(value)); return Number.isFinite(at) ? at : null; };
export function firstNameOf(name: unknown): string | null {
  const first = text(name).split(/\s+/)[0] ?? "";
  return first && /[A-Za-z]/.test(first) ? first.charAt(0).toUpperCase() + first.slice(1) : null;
}
const teamOf = (name: unknown) => { const value = text(name); return value && !/^(unassigned|tbd|none|n\/a)$/i.test(value) ? value : null; };
/** "HH:MM" New York time, or null. */
export function localTimeOf(serviceDateTime: unknown): string | null {
  const at = ms(serviceDateTime);
  if (at === null) return null;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at));
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${value("hour")}:${value("minute")}`;
}
export function serviceOf(job: { serviceName?: unknown; bedrooms?: unknown; bathrooms?: unknown }): string {
  const bedrooms = Number(job.bedrooms), bathrooms = Number(job.bathrooms);
  const size = [bedrooms > 0 ? `${bedrooms} ${bedrooms === 1 ? "bedroom" : "bedrooms"}` : null, bathrooms > 0 ? `${bathrooms} ${bathrooms === 1 ? "bathroom" : "bathrooms"}` : null].filter(Boolean).join(" and ");
  return [text(job.serviceName) || "Home cleaning", size].filter(Boolean).join(", ");
}
export function extrasOf(value: unknown): string[] {
  let list: unknown = value;
  if (typeof value === "string") { try { list = JSON.parse(value); } catch { list = value.split(","); } }
  return Array.isArray(list) ? list.map((item) => text(typeof item === "object" && item ? (item as { name?: unknown }).name : item)).filter(Boolean).slice(0, 20) : [];
}
/** Before photos, then after, then the rest; the team portal's order within each. */
export function orderPhotos(rows: Array<{ photoUrl: unknown; thumbnailUrl: unknown; photoType: unknown }>): PhotoPageData["photos"] {
  const all = rows.filter((row) => isWebLink(row.photoUrl)).map((row) => ({ url: String(row.photoUrl).trim(), thumb: isWebLink(row.thumbnailUrl) ? String(row.thumbnailUrl).trim() : null, kind: kindOf(row.photoType) }));
  return (["before", "after", "general"] as const).flatMap((kind) => all.filter((photo) => photo.kind === kind));
}
export const isRecurringVisit = (recurrence: unknown, frequency: unknown) =>
  recurrence ? recurrence !== "one-time" && isRecurringBookingFrequency(frequency as string) : isRecurringBookingFrequency(frequency as string);

const JOB_SQL = (jobId: number) => sql`SELECT j.id, j.jobDate, j.serviceDateTime, j.customerName, j.customerPhone, j.customerEmail, j.serviceName,
    j.bedrooms, j.bathrooms, j.extras, j.frequency, j.teamName, j.bookingId, b.recurrence, b.status AS bookingRowStatus
  FROM leadflow_jobs j LEFT JOIN bookings b ON b.id = j.bookingId WHERE j.id = ${jobId} LIMIT 1`;
const rowsOf = (result: unknown): any[] => Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : [];

async function jobRow(db: Db, jobId: number) {
  return rowsOf(await db.execute(JOB_SQL(jobId)))[0] ?? null;
}

/** The customer's next active cleaning after this one (same phone), or null. */
async function nextVisitFor(db: Db, phone: unknown, after: string, today: string) {
  const ten = text(phone).replace(/\D/g, "").slice(-10);
  if (ten.length !== 10) return null;
  const from = after > today ? after : today;
  const rows = rowsOf(await db.execute(sql`SELECT j.id, j.jobDate, j.serviceDateTime, b.status AS bookingRowStatus
    FROM leadflow_jobs j LEFT JOIN bookings b ON b.id = j.bookingId
    WHERE RIGHT(REGEXP_REPLACE(j.customerPhone, '[^0-9]', ''), 10) = ${ten} AND j.jobDate > ${after} AND j.jobDate >= ${from}
      AND LOWER(TRIM(COALESCE(j.bookingStatus, ''))) NOT IN (${sql.join(INACTIVE_VISIT.map((status) => sql`${status}`), sql`, `)})
    ORDER BY j.jobDate, j.serviceDateTime, j.id LIMIT 10`));
  const row = rows.find((item) => !(item.bookingRowStatus && CLOSED_BOOKING.has(String(item.bookingRowStatus).toLowerCase())));
  return row ? { jobId: Number(row.id), date: String(row.jobDate).slice(0, 10), time: localTimeOf(row.serviceDateTime) } : null;
}

export function easternToday(nowMs: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(nowMs));
}

/** Everything the page shows. Only the customer's first name; no phone, email, address or visit notes (they can hold door codes). */
export async function readPhotoPage(db: Db, jobId: number, nowMs: number): Promise<(PhotoPageData & { nextVisitJobId: number | null }) | null> {
  const job = await jobRow(db, jobId);
  if (!job) return null;
  const { cleanerPortalJobPhotos, cleanerPortalJobProgress, cleanerPortalJobSignoffs } = await import("../drizzle/schema");
  const [photoRows, progressRows, signoffRows] = await Promise.all([
    db.select({ photoUrl: cleanerPortalJobPhotos.photoUrl, thumbnailUrl: cleanerPortalJobPhotos.thumbnailUrl, photoType: cleanerPortalJobPhotos.photoType })
      .from(cleanerPortalJobPhotos).where(eq(cleanerPortalJobPhotos.leadflowJobId, jobId)).orderBy(asc(cleanerPortalJobPhotos.createdAt), asc(cleanerPortalJobPhotos.id)),
    db.select({ arrivedAt: cleanerPortalJobProgress.arrivedAt, startedAt: cleanerPortalJobProgress.startedAt })
      .from(cleanerPortalJobProgress).where(inArray(cleanerPortalJobProgress.leadflowJobId, [jobId])).limit(1),
    db.select({ signatureUrl: cleanerPortalJobSignoffs.signatureUrl, customerResponse: cleanerPortalJobSignoffs.customerResponse, customerNotes: cleanerPortalJobSignoffs.customerNotes,
      customerNotHome: cleanerPortalJobSignoffs.customerNotHome, signedOffAt: cleanerPortalJobSignoffs.signedOffAt })
      .from(cleanerPortalJobSignoffs).where(eq(cleanerPortalJobSignoffs.leadflowJobId, jobId)).limit(1),
  ]);
  const date = String(job.jobDate).slice(0, 10);
  const next = await nextVisitFor(db, job.customerPhone, date, easternToday(nowMs));
  const signoff = signoffRows[0];
  const signedAt = ms(signoff?.signedOffAt);
  const progress = progressRows[0];
  return {
    firstName: firstNameOf(job.customerName), date, time: localTimeOf(job.serviceDateTime), team: teamOf(job.teamName),
    service: serviceOf(job), extras: extrasOf(job.extras),
    photos: orderPhotos(photoRows),
    arrivedAt: ms(progress?.arrivedAt) ?? ms(progress?.startedAt), finishedAt: signedAt,
    signoff: signoff && signedAt !== null ? { signatureUrl: isWebLink(signoff.signatureUrl) ? signoff.signatureUrl.trim() : null, response: text(signoff.customerResponse) || null,
      note: text(signoff.customerNotes).slice(0, 400) || null, notHome: Boolean(signoff.customerNotHome), at: signedAt } : null,
    recurring: isRecurringVisit(job.recurrence, job.frequency), frequency: text(job.frequency) || null,
    nextVisit: next ? { date: next.date, time: next.time } : null, nextVisitJobId: next?.jobId ?? null,
    reviewUrl: PHOTO_PAGE_REVIEW_URL, officePhone: MIB_OFFICE_PHONE, officeSms: MIB_OFFICE_SMS_LINK,
  };
}

// ─── "Something's not right" ────────────────────────────────────────────────────────────────────────────────
export const RECLEAN_AREAS = ["Kitchen", "Bathrooms", "Bedrooms", "Living areas", "Floors", "Something else"] as const;
export const MAX_REPORT_PHOTOS = 3;
const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
/** At most 3 reports per cleaning per hour, per server (a stuck button or a double tap never floods the board). */
const recentReports = new Map<number, number[]>();
export function reportAllowed(jobId: number, nowMs: number, recent = recentReports): boolean {
  const kept = (recent.get(jobId) ?? []).filter((at) => nowMs - at < 3_600_000);
  if (kept.length >= 3) { recent.set(jobId, kept); return false; }
  recent.set(jobId, [...kept, nowMs]);
  return true;
}

/** The card's words, in the board's alert style (the first line is the title). */
export function recleanCardBody(input: { customerName: string; date: string; team: string | null; areas: string[]; note: string; photos: number }): string {
  return [
    "⚠️ **Reclean request from the photo page**",
    `👤 Customer: ${input.customerName}`,
    `🧹 Team: ${input.team ?? "Unassigned"}`,
    `📅 Cleaning: ${input.date}`,
    input.areas.length ? `📍 Where: ${input.areas.join(", ")}` : null,
    input.photos ? `📷 ${input.photos} ${input.photos === 1 ? "photo" : "photos"} from the customer below` : null,
    input.note ? `"${input.note.replace(/\s+/g, " ").replace(/"/g, "'")}"` : null,
    "Reach out today and set up the re-clean (our 24-hour guarantee).",
  ].filter((line): line is string => Boolean(line)).join("\n");
}

const tokenInput = z.object({ token: z.string().min(1).max(64) });
const jobFromToken = (token: string) => {
  const jobId = readPhotoToken(token, Date.now());
  if (!jobId) throw new TRPCError({ code: "NOT_FOUND", message: "This link has expired or isn't valid." });
  return jobId;
};
async function database() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Please try again in a moment." });
  return db;
}

export const photoPageRouter = router({
  get: publicProcedure.input(tokenInput).query(async ({ input }) => {
    const jobId = jobFromToken(input.token);
    const page = await readPhotoPage(await database(), jobId, Date.now());
    if (!page) throw new TRPCError({ code: "NOT_FOUND", message: "This link has expired or isn't valid." });
    const { nextVisitJobId: _hidden, ...shown } = page;
    return shown;
  }),

  /** My Home, signed in, at the right screen. The sign-in link is made here, on the tap (never on page view). */
  openMyHome: publicProcedure.input(tokenInput.extend({ view: z.enum(["reschedule", "calendar", "book", "plans"]) })).mutation(async ({ input }) => {
    const jobId = jobFromToken(input.token);
    const db = await database();
    const job = await jobRow(db, jobId);
    if (!job) throw new TRPCError({ code: "NOT_FOUND", message: "This link has expired or isn't valid." });
    const next = input.view === "reschedule" || input.view === "calendar" ? await nextVisitFor(db, job.customerPhone, String(job.jobDate).slice(0, 10), easternToday(Date.now())) : null;
    const view = input.view === "plans" ? "book" : input.view;
    const suffix = view === "book" ? "view=book" : next ? `view=${view}&visit=${next.jobId}` : "";
    const phone = text(job.customerPhone);
    if (!phone) return { url: `https://quote.maidinblack.com/my-home${suffix ? `?${suffix}` : ""}` };
    const { getOrCreateCustomerPortalMagicLink } = await import("./customerPortalService");
    const signIn = await getOrCreateCustomerPortalMagicLink(db, { customerName: text(job.customerName) || "Customer", customerPhone: phone, customerEmail: text(job.customerEmail) || null });
    return { url: suffix ? `${signIn}&${suffix}` : signIn };
  }),

  report: publicProcedure.input(tokenInput.extend({
    areas: z.array(z.enum(RECLEAN_AREAS)).max(RECLEAN_AREAS.length).default([]),
    note: z.string().max(1500).default(""),
    photos: z.array(z.object({ type: z.enum(["image/jpeg", "image/png", "image/webp"]), data: z.string().max(Math.ceil(MAX_PHOTO_BYTES * 4 / 3) + 8) })).max(MAX_REPORT_PHOTOS).default([]),
  })).mutation(async ({ input }) => {
    const jobId = jobFromToken(input.token);
    const note = input.note.trim();
    if (!note && !input.areas.length && !input.photos.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Tell us what we should fix." });
    const db = await database();
    const job = await jobRow(db, jobId);
    if (!job) throw new TRPCError({ code: "NOT_FOUND", message: "This link has expired or isn't valid." });
    if (!reportAllowed(jobId, Date.now())) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "We already have your message. Our office will be in touch." });
    const uploaded: Array<{ url: string; thumb: null; kind: "general" }> = [];
    if (input.photos.length) {
      const { storagePut } = await import("./storage");
      for (let index = 0; index < input.photos.length; index++) {
        const photo = input.photos[index];
        const bytes = Buffer.from(photo.data, "base64");
        if (!bytes.length || bytes.length > MAX_PHOTO_BYTES) continue;
        try {
          const extension = photo.type === "image/png" ? "png" : photo.type === "image/webp" ? "webp" : "jpg";
          const { url } = await storagePut(`photo-page-reports/${jobId}/${Date.now()}-${index}.${extension}`, bytes, photo.type);
          if (isWebLink(url)) uploaded.push({ url, thumb: null, kind: "general" });
        } catch (error) {
          console.error("[PhotoPage] A customer photo could not be saved:", error instanceof Error ? error.message : error);
        }
      }
    }
    const date = String(job.jobDate).slice(0, 10);
    const team = teamOf(job.teamName);
    const { opsChatMessages } = await import("../drizzle/schema");
    await db.insert(opsChatMessages).values({
      cleanerJobId: null, channel: "command", authorName: "📸 Photo page", authorRole: "system",
      body: recleanCardBody({ customerName: text(job.customerName) || "A customer", date, team, areas: input.areas, note: note.slice(0, 1500), photos: uploaded.length }),
      mediaUrl: null, quickAction: "reclean_request",
      metadata: JSON.stringify({ leadflowJobId: jobId, source: "photo_page", areas: input.areas,
        ...(uploaded.length ? { cleaningPhotos: { jobId, customer: text(job.customerName), date, time: localTimeOf(job.serviceDateTime), team, photos: uploaded } } : {}) }),
    });
    const { broadcastOpsUpdate } = await import("./sseBroadcast");
    broadcastOpsUpdate("new_message", { channel: "command" });
    return { ok: true as const };
  }),
});

/** The staff link for a cleaning (Booking CRM drawer, AI teammates). */
export function photoPageLinkFor(jobId: number, nowMs = Date.now()) {
  const token = issuePhotoToken(jobId, nowMs);
  return { token, url: photoPageUrl(token), expiresDays: PHOTO_PAGE_DAYS };
}
