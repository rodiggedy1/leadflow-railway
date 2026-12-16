// AI Handling Audit (owner-approved 2026-12-05): admin staff only, read-only.
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { adminAgentProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { auditCsv, buildAuditReport, validRange } from "./aiHandlingAudit";
import { REVIEW_LIMITS, runImprovementReview } from "./aiImprovementReview";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const improvementReviewInputSchema = z.object({
  limit: z.union([z.literal(REVIEW_LIMITS[0]), z.literal(REVIEW_LIMITS[1]), z.literal(REVIEW_LIMITS[2]), z.literal(REVIEW_LIMITS[3])]),
}).strict();
export const aiHandlingAuditInputSchema = z.object({
  from: date, to: date, excludeComplaints: z.boolean(), excludePayment: z.boolean(),
}).strict().refine(input => validRange(input.from, input.to), "Choose a start date on or before the end date, at most 92 days apart.");

async function report(input: z.infer<typeof aiHandlingAuditInputSchema>) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  return buildAuditReport(db, input.from, input.to, input);
}

export const aiHandlingAuditRouter = router({
  report: adminAgentProcedure.input(aiHandlingAuditInputSchema).query(({ input }) => report(input)),
  // The same rows as the page, with names, phone numbers, emails, addresses, apartment numbers and codes removed.
  csv: adminAgentProcedure.input(aiHandlingAuditInputSchema).query(async ({ input }) => {
    const result = await report(input);
    return { filename: `ai-handling-audit-${input.from}-to-${input.to}.csv`, csv: auditCsv(result.rows) };
  }),
  // AI Improvement Review (owner-approved 2026-12-15): the latest N Instinct tasks that needed a person, with their
  // anonymised context, as JSON for analysis. Admin staff only, read-only (SELECT only; nothing is changed or sent).
  improvementReview: adminAgentProcedure.input(improvementReviewInputSchema).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    const review = await runImprovementReview(db, input.limit);
    const day = (review.generatedAt ?? new Date().toISOString()).slice(0, 10);
    return { filename: `ai-improvement-review-last-${input.limit}-${day}.json`, review };
  }),
});
