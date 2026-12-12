/**
 * Customer profile for the new schedule's drawer (owner, 2026-12-11): the same information the old schedule's
 * "client persona" side panel shows (SchedulingTab ClientPersonaPanel, built in schedulingRouter.getSchedule), looked up
 * for ONE customer when the drawer opens. Reads only: nothing is written, sent, called or charged. The old page's AI call
 * summary is left out on purpose (owner: to be rewritten properly later).
 */
import { desc, eq, inArray, sql } from "drizzle-orm";
import { cleanerJobs, completedJobs, confirmationCalls, conversationSessions, fieldMgmtCalls, leadflowJobs, openphoneCallRecordings } from "../drizzle/schema";
import type { getDb } from "./db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type ScheduleClientProfile = {
  jobId: number;
  isVip: boolean;
  history: {
    totalBookings: number;
    lifetimeValue: number;
    avgPrice: number;
    usualTeam: string | null;
    aiMemoryBullets: string[];
    lastJobs: Array<{ jobDate: string | null; serviceType: string | null; price: number | null; rating: number | null; teamName: string | null }>;
    lastMessages: Array<{ content: string; ts: number | null }>;
  } | null;
  /** AI calls (confirmation and field calls) to this customer's number, newest first. */
  recentCalls: Array<{ step: string; outcome: string; summary: string | null; transcript: string | null; durationSeconds: number; createdAt: string }>;
  /** Staff calls through OpenPhone with this customer's number, newest first (at most 5, like the old page). */
  openPhoneCalls: Array<{ direction: string; durationSeconds: number | null; callStartedAt: string; grade: string | null; transcript: string | null }>;
};

const digits10 = (phone: string | null | undefined) => (phone ?? "").replace(/[^\d]/g, "").slice(-10);
const iso = (value: Date | string | number | null | undefined) => {
  const date = value instanceof Date ? value : value == null ? null : new Date(value);
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : new Date(0).toISOString();
};
/** OpenPhone stores the transcript as JSON turns; the old panel showed their text joined. */
function transcriptText(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const turns = JSON.parse(raw);
    if (Array.isArray(turns)) return turns.map((turn: { content?: string }) => turn?.content ?? "").join(" ").trim() || null;
  } catch { /* plain text */ }
  return raw;
}
function gradeOf(debrief: string | null): string | null {
  if (!debrief) return null;
  try { const grade = (JSON.parse(debrief) as { grade?: unknown })?.grade; return typeof grade === "string" && grade ? grade : null; } catch { return null; }
}
/** Same VIP rule as the old panel. */
export const isVipCustomer = (history: { totalBookings: number; lifetimeValue: number } | null) =>
  Boolean(history && (history.totalBookings >= 10 || history.lifetimeValue >= 2000));

const RECENT_AI_CALLS = 5;

export async function readScheduleClientProfile(db: Db, jobId: number): Promise<ScheduleClientProfile | null> {
  const [job] = await db.select({ id: leadflowJobs.id, customerPhone: leadflowJobs.customerPhone, jobDate: leadflowJobs.jobDate })
    .from(leadflowJobs).where(eq(leadflowJobs.id, jobId)).limit(1);
  if (!job) return null;
  const phone10 = digits10(job.customerPhone);
  if (phone10.length !== 10) return { jobId, isVip: false, history: null, recentCalls: [], openPhoneCalls: [] };
  const e164 = `+1${phone10}`;
  const samePhone = (column: unknown) => sql`RIGHT(REGEXP_REPLACE(${column}, '[^0-9]', ''), 10) = ${phone10}`;

  const [historyRows, ratingRows, sessionRows, openPhoneRows, fieldRows, confirmationRows] = await Promise.all([
    // Cleanings and lifetime value (the old panel: completed_jobs by phone).
    db.select({ lastBookingPrice: completedJobs.lastBookingPrice }).from(completedJobs).where(inArray(completedJobs.phone, [e164])).orderBy(desc(completedJobs.jobDate)).limit(1000),
    // Past jobs with team, price and rating, before this job's date (the old panel: cleaner_jobs by phone).
    db.select({ jobDate: cleanerJobs.jobDate, serviceType: cleanerJobs.serviceType, jobRevenue: cleanerJobs.jobRevenue, customerRating: cleanerJobs.customerRating, teamName: cleanerJobs.teamName })
      .from(cleanerJobs).where(sql`${samePhone(cleanerJobs.customerPhone)} AND ${cleanerJobs.jobDate} < ${job.jobDate} AND ${cleanerJobs.customerPhone} IS NOT NULL`)
      .orderBy(desc(cleanerJobs.jobDate)).limit(10),
    // Text conversations: last customer messages and AI memory.
    db.select({ messageHistory: conversationSessions.messageHistory, csMemoryCache: conversationSessions.csMemoryCache })
      .from(conversationSessions).where(samePhone(conversationSessions.leadPhone)).orderBy(desc(conversationSessions.updatedAt)).limit(3),
    db.select({ direction: openphoneCallRecordings.direction, durationSeconds: openphoneCallRecordings.durationSeconds, callStartedAt: openphoneCallRecordings.callStartedAt,
      callDebrief: openphoneCallRecordings.callDebrief, transcript: openphoneCallRecordings.transcript })
      .from(openphoneCallRecordings).where(inArray(openphoneCallRecordings.callerPhone, [e164])).orderBy(desc(openphoneCallRecordings.callStartedAt)).limit(5),
    db.select({ step: fieldMgmtCalls.step, outcome: fieldMgmtCalls.outcome, summary: fieldMgmtCalls.summary, transcript: fieldMgmtCalls.transcript,
      durationSeconds: fieldMgmtCalls.durationSeconds, createdAt: fieldMgmtCalls.createdAt })
      .from(fieldMgmtCalls).where(samePhone(fieldMgmtCalls.calledPhone)).orderBy(desc(fieldMgmtCalls.createdAt)).limit(RECENT_AI_CALLS),
    db.select({ status: confirmationCalls.status, aiOutcome: confirmationCalls.aiOutcome, manualOutcome: confirmationCalls.manualOutcome, summary: confirmationCalls.summary,
      transcript: confirmationCalls.transcript, durationSeconds: confirmationCalls.durationSeconds, firedAt: confirmationCalls.firedAt })
      .from(confirmationCalls).where(samePhone(confirmationCalls.calledPhone)).orderBy(desc(confirmationCalls.firedAt)).limit(RECENT_AI_CALLS),
  ]);

  const totalBookings = historyRows.length;
  const lifetimeValue = historyRows.reduce((sum, row) => sum + (row.lastBookingPrice ?? 0), 0);
  const avgPrice = totalBookings > 0 ? Math.round(lifetimeValue / totalBookings) : 0;
  const lastJobs = ratingRows.slice(0, 3).map(row => ({
    jobDate: row.jobDate, serviceType: row.serviceType, price: row.jobRevenue ? Math.round(parseFloat(row.jobRevenue)) : null,
    rating: row.customerRating ?? null, teamName: row.teamName ?? null,
  }));
  const teamCounts = new Map<string, number>();
  for (const row of ratingRows) if (row.teamName) teamCounts.set(row.teamName, (teamCounts.get(row.teamName) ?? 0) + 1);
  const usualTeam = teamCounts.size ? Array.from(teamCounts.entries()).sort((a, b) => b[1] - a[1])[0][0] : null;
  const lastMessages: Array<{ content: string; ts: number | null }> = [];
  for (const session of sessionRows) {
    if (lastMessages.length >= 3) break;
    try {
      const turns: Array<{ role: string; content: string; ts?: number }> = JSON.parse(session.messageHistory ?? "[]");
      for (const turn of turns.filter(item => item.role === "user").slice(-3).reverse()) {
        if (lastMessages.length >= 3) break;
        if (typeof turn.content === "string") lastMessages.push({ content: turn.content, ts: turn.ts ?? null });
      }
    } catch { /* unreadable history: skipped, as on the old page */ }
  }
  let aiMemoryBullets: string[] = [];
  const memorySession = sessionRows.find(session => session.csMemoryCache != null) ?? sessionRows[0];
  if (memorySession?.csMemoryCache) {
    try { const parsed = JSON.parse(memorySession.csMemoryCache); if (Array.isArray(parsed)) aiMemoryBullets = parsed.filter((item: unknown): item is string => typeof item === "string"); } catch { /* skipped */ }
  }
  const hasHistory = totalBookings > 0 || ratingRows.length > 0 || sessionRows.length > 0;
  const history = hasHistory ? { totalBookings, lifetimeValue, avgPrice, usualTeam, aiMemoryBullets, lastJobs, lastMessages } : null;

  const recentCalls = [
    ...fieldRows.map(row => ({ step: row.step, outcome: row.outcome, summary: row.summary ?? null, transcript: row.transcript ?? null, durationSeconds: row.durationSeconds ?? 0, createdAt: iso(row.createdAt) })),
    ...confirmationRows.filter(row => row.transcript || row.summary).map(row => ({ step: "confirmation_call", outcome: row.manualOutcome ?? row.aiOutcome ?? row.status ?? "unknown",
      summary: row.summary ?? null, transcript: row.transcript ?? null, durationSeconds: row.durationSeconds ?? 0, createdAt: iso(row.firedAt) })),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, RECENT_AI_CALLS);
  const openPhoneCalls = openPhoneRows.map(row => ({ direction: row.direction, durationSeconds: row.durationSeconds ?? null, callStartedAt: iso(row.callStartedAt),
    grade: gradeOf(row.callDebrief), transcript: transcriptText(row.transcript) }));

  return { jobId, isVip: isVipCustomer(history), history, recentCalls, openPhoneCalls };
}
