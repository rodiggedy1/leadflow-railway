// A person's one tap on a fee, money or schedule-conflict step of a card (owner-approved 2026-12-30, ./instinct/changeFlags).
// It records the answer and, when it was the last thing on the card, closes it. It never charges or refunds anything.
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { CHANGE_FLAG_DECISIONS, customerTaskSchema } from "../shared/claudeCustomerTasks";
import { opsChatProcedure, router } from "./_core/trpc";

export const changeFlagsRouter = router({
  answer: opsChatProcedure.input(z.object({ id: z.number().int().positive(), itemId: z.string().min(1), decision: z.enum(CHANGE_FLAG_DECISIONS) }).strict()).output(customerTaskSchema)
    .mutation(async ({ input, ctx }) => {
      const { createClaudeCustomerTasksStore, CustomerTaskStoreError } = await import("./instinct/claudeCustomerTasksStore");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable." });
      try {
        const task = await createClaudeCustomerTasksStore(db).answerFlag(input.id, input.itemId, input.decision, { id: ctx.opsCaller.id, name: ctx.opsCaller.name });
        try { (await import("./sseBroadcast")).broadcastOpsUpdate("task_update", { channel: "command" }); } catch { /* screen refresh only */ }
        return task;
      } catch (error) {
        if (error instanceof CustomerTaskStoreError) throw new TRPCError({ code: error.code, message: error.message });
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The answer could not be saved.", cause: error });
      }
    }),
});
