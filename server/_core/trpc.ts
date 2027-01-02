import { NOT_ADMIN_ERR_MSG, UNAUTHED_ERR_MSG } from '@shared/const';
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import { getAgentFromRequest } from "./agentAuth";
import { getCleanerFromRequest } from "./cleanerAuth";
import { z } from "zod";
import { recordSpeed } from "../speedTimings";

// ── lastSeenAt throttle ───────────────────────────────────────────────────────
// Prevents a DB write on every opsChatProcedure call.
// Writes only when: (a) >30s since last write, OR (b) caller was absent for >30s
// (offline→online transition) — ensures the first activity after reconnect is
// immediately reflected in the presence indicator.
//
// Key: agent email or owner openId. Value: timestamp of last DB write (ms).
const lastSeenAtCache = new Map<string, number>();
const LAST_SEEN_THROTTLE_MS = 30_000; // 30 seconds

function shouldWriteLastSeenAt(key: string): boolean {
  const now = Date.now();
  const lastWrite = lastSeenAtCache.get(key);
  // Write if: never written, OR >30s since last write (covers offline→online:
  // if absent >30s the cache entry is stale and we write immediately).
  if (lastWrite === undefined || now - lastWrite >= LAST_SEEN_THROTTLE_MS) {
    lastSeenAtCache.set(key, now);
    return true;
  }
  return false;
}

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
});

export const router = t.router;

// ── Per-procedure timing instrumentation ──────────────────────────────────────
// Logs every procedure call that takes > 250ms, with DB pool queue depth.
// Stays in place until QUEUE_LIMIT failures are gone and we have a ranked
// list of the heaviest DB consumers.
const timingMiddleware = t.middleware(async (opts) => {
  const start = Date.now();
  const result = await opts.next();
  const durationMs = Date.now() - start;
  if (durationMs > 250) {
    try {
      const { getPool } = await import('../db');
      const pool = getPool();
      const corePool = (pool as any)?.pool;
      console.warn('[tRPC Slow]', {
        path: opts.path,
        duration_ms: durationMs,
        pool_all:   corePool?._allConnections?.length  ?? -1,
        pool_free:  corePool?._freeConnections?.length ?? -1,
        pool_queue: corePool?._connectionQueue?.length ?? -1,
      });
    } catch {
      console.warn('[tRPC Slow]', { path: opts.path, duration_ms: durationMs });
    }
  }
  return result;
});

// Speed timing (owner-approved 2027-01-02): how long the server spent on each request, by request name only, kept in
// memory for the admin Speed page (server/speedTimings.ts). Every procedure below starts from this one.
const speedMiddleware = t.middleware(async (opts) => {
  const start = performance.now();
  const result = await opts.next();
  recordSpeed("server", opts.path, performance.now() - start);
  return result;
});
const timedProcedure = t.procedure.use(speedMiddleware);

// These are the unchanged existing manual-send input shapes, used ONLY to avoid
// cancelling an automatic first reply on a request the original handler rejects.
// They do not validate or limit Claude's generated response.
const thumbtackManualSendInputs = {
  "leads.sendMessage": z.object({
    sessionId: z.number().int().positive(),
    message: z.string().min(1).max(1600),
    fromNumberId: z.string().optional(),
    isVoiceCommand: z.boolean().optional(),
    source: z.enum(["cs_inbox"]).optional(),
  }),
  "leads.sendWorkspaceMessage": z.object({
    phone: z.string().min(7),
    message: z.string().min(1).max(1600),
    name: z.string().optional(),
  }),
};
const thumbtackManualSendMiddleware = t.middleware(async opts => {
  if (process.env.THUMBTACK_CLAUDE_FIRST_RESPONSE_ENABLED !== "true" || opts.type !== "mutation"
    || !(opts.path in thumbtackManualSendInputs)) return opts.next();
  const schema = thumbtackManualSendInputs[opts.path as keyof typeof thumbtackManualSendInputs];
  const parsed = schema.safeParse(await opts.getRawInput());
  if (!parsed.success) return opts.next();
  // Do not let an unauthenticated request cancel a pending native lead response.
  let staff = Boolean(opts.ctx.user);
  if (!staff) {
    try { staff = Boolean(await getAgentFromRequest(opts.ctx.req)); }
    catch { return opts.next(); }
  }
  if (!staff) return opts.next();
  const input = parsed.data as { sessionId?: number; phone?: string };
  try {
    const { guardClaudeThumbtackManualSend } = await import("../instinct/claudeThumbtackFirstResponse");
    await guardClaudeThumbtackManualSend({ sessionId: input.sessionId, phone: input.phone });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const pending = message === "AUTO_FIRST_RESPONSE_IN_FLIGHT" || message === "AUTO_FIRST_RESPONSE_REVIEW_REQUIRED";
    throw new TRPCError({ code: pending ? "CONFLICT" : "INTERNAL_SERVER_ERROR",
      message: pending ? "This lead's first reply is already sending or needs its send result checked. No additional SMS was sent."
        : "The lead's first-response status could not be checked. No SMS was sent." });
  }
  return opts.next();
});

const customerReplyManualSendMiddleware = t.middleware(async opts => {
  if (process.env.CLAUDE_CUSTOMER_SMS_ENABLED !== "true" || opts.type !== "mutation"
    || !(opts.path in thumbtackManualSendInputs)) return opts.next();
  const schema = thumbtackManualSendInputs[opts.path as keyof typeof thumbtackManualSendInputs];
  const parsed = schema.safeParse(await opts.getRawInput());
  if (!parsed.success) return opts.next();
  let staff = Boolean(opts.ctx.user), agent: Awaited<ReturnType<typeof getAgentFromRequest>> = null;
  if (!staff) {
    try { agent = await getAgentFromRequest(opts.ctx.req); staff = Boolean(agent); }
    catch { return opts.next(); }
  }
  if (!staff) return opts.next();
  const input = parsed.data as { sessionId?: number; phone?: string };
  try {
    const { guardClaudeCustomerManualSend } = await import("../instinct/claudeCustomerSmsManualGuard");
    await guardClaudeCustomerManualSend({ sessionId: input.sessionId, phone: input.phone });
  } catch (error) {
    const uncertain = error instanceof Error && error.message === "CUSTOMER_REPLY_IN_FLIGHT_OR_UNCERTAIN";
    throw new TRPCError({ code: uncertain ? "CONFLICT" : "INTERNAL_SERVER_ERROR",
      message: uncertain ? "The automatic customer reply is sending or its outcome needs review. No additional SMS was sent."
        : "The automatic customer reply status could not be checked. No SMS was sent." });
  }
  // Owner, 2026-12-02: a staff text pauses Instinct for this customer for 15 minutes. Recorded before the send so a customer
  // text arriving meanwhile already sees it; it never blocks or changes the send.
  try {
    const { recordStaffSendSafely } = await import("../instinct/conversationPause");
    await recordStaffSendSafely({ sessionId: input.sessionId, phone: input.phone,
      byName: agent?.agentName ?? (opts.ctx.user as { name?: string | null } | null)?.name ?? null, byAgentId: agent?.agentId ?? null });
  } catch { /* never affects the send */ }
  return opts.next();
});

export const publicProcedure = timedProcedure.use(timingMiddleware).use(thumbtackManualSendMiddleware).use(customerReplyManualSendMiddleware);

const requireUser = t.middleware(async opts => {
  const { ctx, next } = opts;

  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }

  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});

export const protectedProcedure = timedProcedure.use(requireUser);

export const adminProcedure = timedProcedure.use(
  t.middleware(async opts => {
    const { ctx, next } = opts;

    if (!ctx.user || ctx.user.role !== 'admin') {
      throw new TRPCError({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
    }

    return next({
      ctx: {
        ...ctx,
        user: ctx.user,
      },
    });
  }),
);

/**
 * agentProcedure — validates the agent cookie session (any logged-in agent, not just admin).
 * Use this for procedures accessible to all agents.
 */
export const agentProcedure = timedProcedure.use(
  t.middleware(async opts => {
    const { ctx, next } = opts;
    const agent = await getAgentFromRequest(ctx.req);
    if (!agent) {
      throw new TRPCError({ code: "UNAUTHORIZED", message: "Agent login required" });
    }
    return next({
      ctx: {
        ...ctx,
        agent,
      },
    });
  }),
);

/**
 * Requires the same active-agent page permission that AdminPageGuard uses for
 * an operational page. A page-visible control must not be blocked by a more
 * restrictive server procedure than the page itself.
 */
export function agentPageProcedure(pageId: string) {
  return timedProcedure.use(
    t.middleware(async opts => {
      const { ctx, next } = opts;
      const session = await getAgentFromRequest(ctx.req);
      if (!session) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Agent login required" });
      }
      const { getAgentById } = await import("../db");
      const agent = await getAgentById(session.agentId);
      if (!agent || agent.isActive !== 1) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Agent login required" });
      }
      let pagePermissions: string[] | null = null;
      if (agent.pagePermissions !== null && agent.pagePermissions !== undefined) {
        try {
          const parsed = JSON.parse(agent.pagePermissions);
          pagePermissions = Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
        } catch {
          // Match agents.me and AdminPageGuard: malformed historical data means unrestricted.
          pagePermissions = null;
        }
      }
      if (agent.isAdmin !== 1 && pagePermissions !== null && !pagePermissions.includes(pageId)) {
        throw new TRPCError({ code: "FORBIDDEN", message: `${pageId} access required` });
      }
      return next({
        ctx: {
          ...ctx,
          agent: {
            agentId: agent.id,
            agentName: agent.name,
            agentEmail: agent.email,
            isAdmin: agent.isAdmin === 1,
          },
        },
      });
    }),
  );
}

export const bookingsAgentProcedure = agentPageProcedure("bookings");

/**
 * adminAgentProcedure — validates the agent cookie session and requires isAdmin=true.
 * Use this for all admin-only procedures instead of protectedProcedure (which requires Manus OAuth).
 */
export const adminAgentProcedure = timedProcedure.use(
  t.middleware(async opts => {
    const { ctx, next } = opts;
    const agent = await getAgentFromRequest(ctx.req);
    if (!agent) {
      throw new TRPCError({ code: "UNAUTHORIZED", message: "Agent login required" });
    }
    if (!agent.isAdmin) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Admin access required" });
    }
    return next({
      ctx: {
        ...ctx,
        agent,
      },
    });
  }),
);

/**
 * opsChatProcedure — accepts EITHER a Manus OAuth owner session OR an agent session.
 * Use this for all OpsChat procedures so both the owner and agents can access them.
 * Injects ctx.opsCaller = { id: string; name: string; isOwner: boolean }
 */
export const opsChatProcedure = timedProcedure.use(
  t.middleware(async opts => {
    const { ctx, next } = opts;

    // First try Manus OAuth (owner)
    if (ctx.user) {
      // Fire-and-forget lastSeenAt heartbeat for owner (non-blocking)
      // Throttled to once per 30s per caller (shouldWriteLastSeenAt) to avoid a DB
      // write on every tRPC request. The offline→online transition is covered because
      // if the owner was absent >30s the cache entry is stale and we write immediately.
      if (shouldWriteLastSeenAt(ctx.user.openId)) {
        try {
          const { getDb } = await import("../db");
          const { agents } = await import("../../drizzle/schema");
          const { like } = await import("drizzle-orm");
          const db = await getDb();
          if (db && ctx.user.name) {
            const firstName = ctx.user.name.split(/\s+/)[0];
            db.update(agents)
              .set({ lastSeenAt: new Date() })
              .where(like(agents.name, `${firstName}%`))
              .execute()
              .catch(() => { /* ignore */ });
          }
        } catch { /* ignore */ }
      }
      return next({
        ctx: {
          ...ctx,
          opsCaller: {
            id: ctx.user.openId,
            name: ctx.user.name ?? "Owner",
            isOwner: true,
          },
        },
      });
    }

    // Fallback: try agent session cookie
    const agent = await getAgentFromRequest(ctx.req);
    if (agent) {
      // Fire-and-forget lastSeenAt heartbeat (non-blocking)
      // Throttled to once per 30s per agent email (shouldWriteLastSeenAt).
      if (shouldWriteLastSeenAt(agent.agentEmail)) {
        try {
          const { getDb } = await import("../db");
          const { agents } = await import("../../drizzle/schema");
          const { eq } = await import("drizzle-orm");
          const db = await getDb();
          if (db) {
            db.update(agents)
              .set({ lastSeenAt: new Date() })
              .where(eq(agents.email, agent.agentEmail))
              .execute()
              .catch(() => { /* ignore */ });
          }
        } catch { /* ignore */ }
      }
      return next({
        ctx: {
          ...ctx,
          opsCaller: {
            id: String(agent.agentId),
            email: agent.agentEmail,  // email used for DB lookups
            name: agent.agentName,
            isOwner: false,
          },
        },
      });
    }

    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }),
).use(async opts => {
  if (opts.type === "mutation" && opts.path === "opsChat.dismissSystemCard") {
    const parsedCard = z.object({ messageId: z.number().int().positive() }).safeParse(await opts.getRawInput());
    if (parsedCard.success) {
      try {
        const { guardClaudeCustomerTaskCardAction } = await import("../instinct/claudeCustomerSmsManualGuard");
        await guardClaudeCustomerTaskCardAction(parsedCard.data.messageId);
      } catch (error) {
        const task = error instanceof Error && error.message === "CUSTOMER_TASK_CARD_PROTECTED";
        throw new TRPCError({ code: task ? "CONFLICT" : "INTERNAL_SERVER_ERROR",
          message: task ? "Customer tasks cannot be dismissed as alerts. Claim the task and confirm completion in its task card."
            : "The card's task status could not be checked. No card was dismissed." });
      }
    }
  }
  if (opts.type !== "mutation" || !["opsChat.approveSmsDraft", "opsChat.dismissSmsDraft", "opsChat.retrySmsDraft"].includes(opts.path))
    return opts.next();
  const parsed = z.object({ draftId: z.number().int().positive() }).safeParse(await opts.getRawInput());
  if (!parsed.success) return opts.next();
  // Automatic send receipts stay protected even after the feature is disabled.
  // Ordinary Madison rows and their existing actions are otherwise untouched.
  try {
    const { guardClaudeThumbtackLegacyDraftAction } = await import("../instinct/claudeThumbtackFirstResponse");
    await guardClaudeThumbtackLegacyDraftAction(parsed.data.draftId);
    const { guardClaudeCustomerLegacyDraftAction } = await import("../instinct/claudeCustomerSmsManualGuard");
    await guardClaudeCustomerLegacyDraftAction(parsed.data.draftId);
  } catch (error) {
    if (error instanceof Error && error.message === "CUSTOMER_REPLY_RECEIPT_PROTECTED") {
      throw new TRPCError({ code: "CONFLICT", message: "This is an automatic customer reply receipt, not a review draft. It cannot be dismissed, retried or sent again." });
    }
    const protectedRecord = error instanceof Error && error.message === "AUTO_FIRST_RESPONSE_PROTECTED";
    throw new TRPCError({ code: protectedRecord ? "CONFLICT" : "INTERNAL_SERVER_ERROR",
      message: protectedRecord ? "This is an automatic first-response send record, not a review draft. Its send receipt cannot be dismissed, retried or sent again."
        : "The draft's send-record status could not be checked. No draft action was performed." });
  }
  return opts.next();
});

/**
 * cleanerProcedure — validates the cleaner cookie session.
 * Use this for all cleaner portal procedures.
 */
export const cleanerProcedure = timedProcedure.use(
  t.middleware(async opts => {
    const { ctx, next } = opts;
    const cleaner = await getCleanerFromRequest(ctx.req);
    if (!cleaner) {
      throw new TRPCError({ code: "UNAUTHORIZED", message: "Cleaner login required" });
    }
    return next({
      ctx: {
        ...ctx,
        cleaner,
      },
    });
  }),
);
