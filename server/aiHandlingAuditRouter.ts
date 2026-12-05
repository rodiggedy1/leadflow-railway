// AI Handling Audit (owner-approved 2026-12-05): admin staff only, read-only.
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { adminAgentProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { auditCsv, buildAuditReport, validRange } from "./aiHandlingAudit";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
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
});
