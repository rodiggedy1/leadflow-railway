/** The admin Speed page's one read (owner-approved 2027-01-02, speed stage 1): the in-memory speed numbers. */
import { adminAgentProcedure, router } from "./_core/trpc";
import { speedSummary } from "./speedTimings";

export const speedRouter = router({
  summary: adminAgentProcedure.query(() => speedSummary()),
});
