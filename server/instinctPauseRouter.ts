/**
 * Command chat's AI switch (owner-approved 2026-12-02): whether Instinct is answering a customer's texts, "Pause AI",
 * "Turn AI back on", and the typing signal. Signed-in staff only. Nothing here sends a text.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { agentProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { claudeCustomerSmsConfig } from "./instinct/claudeCustomerSms";
import { INSTINCT_PAUSE_MS, maskPhone, noteStaffTyping, pausePhoneKey, pauseInstinct, readInstinctPause, resumeInstinct, staffTypingNow } from "./instinct/conversationPause";

const phoneInput = z.object({ phone: z.string().min(7).max(40) });

async function database() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The AI status is unavailable right now. Please try again." });
  return db;
}
function key(phone: string): string {
  const normalized = pausePhoneKey(phone);
  if (!normalized) throw new TRPCError({ code: "BAD_REQUEST", message: "This conversation has no customer phone number." });
  return normalized;
}
async function status(phone: string) {
  const state = await readInstinctPause(await database(), phone);
  // When Instinct's text replies are switched off for LeadFlow, Command chat shows no AI switch at all.
  return { ...state, instinctAnswersTexts: claudeCustomerSmsConfig() !== null, pauseHours: INSTINCT_PAUSE_MS / 3_600_000, serverNow: Date.now() };
}

export const instinctPauseRouter = router({
  status: agentProcedure.input(phoneInput).query(async ({ input }) => status(key(input.phone))),

  pause: agentProcedure.input(phoneInput).mutation(async ({ input, ctx }) => {
    const phone = key(input.phone);
    await pauseInstinct(await database(), { phone, source: "button", byName: ctx.agent.agentName, byAgentId: ctx.agent.agentId });
    console.log(`[InstinctPause] ${ctx.agent.agentName} paused Instinct for ${maskPhone(phone)} (3 hours)`);
    return status(phone);
  }),

  resume: agentProcedure.input(phoneInput).mutation(async ({ input, ctx }) => {
    const phone = key(input.phone);
    await resumeInstinct(await database(), { phone, byName: ctx.agent.agentName });
    console.log(`[InstinctPause] ${ctx.agent.agentName} turned Instinct back on for ${maskPhone(phone)}`);
    return status(phone);
  }),

  /** Sent by the Command chat composer every few seconds while staff type to this customer, and once when they stop. */
  typing: agentProcedure.input(phoneInput.extend({ typing: z.boolean() })).mutation(({ input, ctx }) => {
    const phone = pausePhoneKey(input.phone);
    if (phone) noteStaffTyping(phone, ctx.agent.agentName, input.typing);
    return { ok: true, typing: phone ? staffTypingNow(phone) !== null : false };
  }),
});
