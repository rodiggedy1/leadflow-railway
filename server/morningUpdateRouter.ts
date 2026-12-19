/**
 * Home's morning update (owner-approved 2026-12-19, server/maya/morning.ts): today's updates from the AI teammates with
 * duties, and Refresh (runs everyone's check now, the same work as the 7:00 AM job; one run at a time).
 */
import { getDb } from "./db";
import { opsChatProcedure, router } from "./_core/trpc";
import { morningToday } from "./maya/morning";

export const morningUpdateRouter = router({
  today: opsChatProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    return await morningToday(db, Date.now());
  }),
  refresh: opsChatProcedure.mutation(async () => {
    const { startMorningUpdatesLive } = await import("./maya/live");
    const started = await startMorningUpdatesLive("refresh");
    // The check takes a minute or two; Home shows "Checking…" and picks up each update as it is posted.
    if (started.started) void started.done.then((summary) => console.info(`[Morning] Refresh finished: ${summary.checked} checked, ${summary.failed} failed`));
    return started.started ? { started: true as const } : { started: false as const, reason: started.reason };
  }),
});
