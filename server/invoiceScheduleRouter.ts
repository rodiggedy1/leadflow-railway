/**
 * The invoice set-up card's and the Invoices page's buttons (owner-approved 2026-12-25, ./invoiceSchedules).
 * Seeing invoices and creating or sending them (the card, the person view, Confirm, Resume, reminders on) needs an active
 * admin: the same people who can see and issue invoices on the Invoices page today. Stopping things (Cancel, Pause, Stop,
 * reminders off) works for anyone in the chat.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { agents } from "../drizzle/schema";
import { getDb } from "./db";
import { opsChatProcedure, router } from "./_core/trpc";
import * as schedules from "./invoiceSchedules";
import { liveInvoiceDeps } from "./invoiceSchedulesLive";

type Caller = { id?: string; name?: string; isOwner?: boolean };
const caller = (ctx: unknown): Caller => (ctx as { opsCaller?: Caller }).opsCaller ?? {};
const callerName = (ctx: unknown) => caller(ctx).name || "Someone";

/** The owner, or an active admin agent (payableInvoiceRoutes' rule for issuing and sending invoices). */
export async function isInvoiceAdmin(who: Caller): Promise<boolean> {
  if (who.isOwner) return true;
  const id = Number(who.id);
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  const db = await getDb();
  if (!db) return false;
  const [agent] = await db.select({ isAdmin: agents.isAdmin, isActive: agents.isActive }).from(agents).where(eq(agents.id, id)).limit(1);
  return Boolean(agent?.isAdmin && agent.isActive);
}
async function requireAdmin(ctx: unknown) {
  if (!(await isInvoiceAdmin(caller(ctx)))) throw new TRPCError({ code: "FORBIDDEN", message: "Only an admin can see, create or send invoices." });
}

const id = z.object({ id: z.number().int().positive() });

export const invoiceScheduleRouter = router({
  get: opsChatProcedure.input(id).query(async ({ input, ctx }) => {
    await requireAdmin(ctx);
    return schedules.setupView(liveInvoiceDeps(), input.id, true);
  }),
  confirm: opsChatProcedure.input(id).mutation(async ({ input, ctx }) => {
    await requireAdmin(ctx);
    return schedules.confirmSetup(liveInvoiceDeps(), input.id, callerName(ctx));
  }),
  cancel: opsChatProcedure.input(id).mutation(async ({ input }) => schedules.cancelSetup(liveInvoiceDeps(), input.id)),
  pause: opsChatProcedure.input(id).mutation(async ({ input }) => schedules.pauseSetup(liveInvoiceDeps(), input.id)),
  stop: opsChatProcedure.input(id).mutation(async ({ input }) => schedules.stopSetup(liveInvoiceDeps(), input.id)),
  resume: opsChatProcedure.input(id).mutation(async ({ input, ctx }) => {
    await requireAdmin(ctx);
    return schedules.resumeSetup(liveInvoiceDeps(), input.id);
  }),
  reminders: opsChatProcedure.input(z.object({ invoiceId: z.number().int().positive(), on: z.boolean() })).mutation(async ({ input, ctx }) => {
    if (input.on) await requireAdmin(ctx);
    return schedules.setReminders(liveInvoiceDeps(), input.invoiceId, input.on, callerName(ctx), null);
  }),
  /** One person's invoices (name, invoice number, email or phone) and their set-ups; blank shows the running set-ups. */
  person: opsChatProcedure.input(z.object({ search: z.string().max(320) })).query(async ({ input, ctx }) => {
    await requireAdmin(ctx);
    const { runtimeInvoiceService } = await import("./payableInvoiceRoutes");
    return schedules.personView(liveInvoiceDeps(), input.search, search => runtimeInvoiceService().searchExisting({ search }));
  }),
});
