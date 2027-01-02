/**
 * POST /api/speed-report — staff browsers send their speed timings here (owner-approved 2027-01-02, speed stage 1).
 *
 * Same sign-in check as the live board signal (/api/ops-stream): a staff or owner session, checked locally with no
 * database call. The report is kept in memory only (server/speedTimings.ts), which drops any name that could hold
 * customer data. It is not a tRPC request, so it never marks the shared board copies as changed.
 */
import type { Express, Request, Response } from "express";
import { isAuthorizedOpsUser } from "./opsStream";
import { recordSpeedReport } from "./speedTimings";

export const SPEED_REPORT_PATH = "/api/speed-report";

export function registerSpeedReportRoute(app: Express, isAuthorized: (req: Request) => Promise<boolean> = isAuthorizedOpsUser) {
  app.post(SPEED_REPORT_PATH, async (req: Request, res: Response) => {
    try {
      if (!(await isAuthorized(req))) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
      recordSpeedReport(req.body);
      res.status(204).set("Cache-Control", "no-store").end();
    } catch {
      res.status(204).end();
    }
  });
}
