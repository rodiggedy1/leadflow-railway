/**
 * The group text card's buttons (owner-approved 2026-12-23, ./groupTexts): see it, Send (once), Stop, Retry, Remind, Resume,
 * and while it is a draft: tick/untick people, change the words, Cancel. Anyone in the chat can use them; the card says
 * who pressed Send.
 */
import { z } from "zod";
import { getDb } from "./db";
import { opsChatProcedure, router } from "./_core/trpc";
import * as groupTexts from "./groupTexts";
import { liveGroupTextDeps } from "./groupTextLive";

async function db() {
  const database = await getDb();
  if (!database) throw new Error("DB unavailable");
  return database;
}
const caller = (ctx: unknown) => (ctx as { opsCaller?: { name?: string } }).opsCaller?.name || "Someone";
const id = z.object({ id: z.number().int().positive() });

export const groupTextRouter = router({
  get: opsChatProcedure.input(id).query(async ({ input }) => groupTexts.groupTextView(await db(), input.id)),
  send: opsChatProcedure.input(id).mutation(async ({ input, ctx }) => {
    const database = await db();
    return groupTexts.sendGroupText(database, input.id, caller(ctx), liveGroupTextDeps(database));
  }),
  stop: opsChatProcedure.input(id).mutation(async ({ input }) => {
    const database = await db();
    return groupTexts.stopGroupText(database, input.id, liveGroupTextDeps(database));
  }),
  cancel: opsChatProcedure.input(id).mutation(async ({ input }) => {
    const database = await db();
    return groupTexts.cancelGroupText(database, input.id, liveGroupTextDeps(database));
  }),
  retry: opsChatProcedure.input(id.extend({ recipientIds: z.array(z.number().int().positive()).max(groupTexts.GROUP_TEXT_MAX_PEOPLE).optional(),
    confirmUncertain: z.boolean().optional() })).mutation(async ({ input }) => {
    const database = await db();
    return groupTexts.retryGroupText(database, input.id, liveGroupTextDeps(database), input.recipientIds, { confirmUncertain: input.confirmUncertain === true });
  }),
  resume: opsChatProcedure.input(id).mutation(async ({ input, ctx }) => {
    const database = await db();
    return groupTexts.resumeGroupText(database, input.id, caller(ctx), liveGroupTextDeps(database));
  }),
  remind: opsChatProcedure.input(id).mutation(async ({ input }) => {
    const database = await db();
    return groupTexts.remindGroupText(database, input.id, liveGroupTextDeps(database));
  }),
  setIncluded: opsChatProcedure.input(id.extend({ recipientId: z.number().int().positive(), included: z.boolean() })).mutation(async ({ input }) =>
    groupTexts.setIncluded(await db(), input.id, input.recipientId, input.included)),
  edit: opsChatProcedure.input(id.extend({ textEn: z.string().max(1600), textEs: z.string().max(1600).nullable() })).mutation(async ({ input }) =>
    groupTexts.editGroupText(await db(), input.id, input.textEn, input.textEs)),
});
