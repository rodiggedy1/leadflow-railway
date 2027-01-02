/**
 * opsChatRouter — tRPC procedures for the internal OpsChat tool.
 *
 * Procedures:
 *   opsChat.listTodayJobs     — today's cleaner jobs with status, issue, team
 *   opsChat.getJobDetail      — full job detail + live timeline + thread
 *   opsChat.sendMessage       — post an internal ops message to a job thread or channel
 *   opsChat.listChannelMessages — fetch messages for a named channel
 *   opsChat.getChannelCounts  — unread/total counts per channel for the sidebar
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { opsChatProcedure, router } from "./_core/trpc";
import { storagePut } from "./storage";
import { getDb, getAllAgents } from "./db";
import { sendPushToAll } from "./webPush";
import {
  cleanerJobs,
  cleanerProfiles,
  completedJobs,
  conversationSessions,
  fieldMgmtLog,
  jobPhotos,
  jobStatusHistory,
  jobSmsReplies,
  opsChatMessages,
  issueFlags,
  issueOwnership,
  issueComments,
  opsChatReads,
  opsChatReactions,
  channelPins,
  opsReminders,
  agents,
  users,
  quoteLeads,
  chatSuperAlerts,
  issueEngineTable,
  issueEngineTimeline,
  madisonSmsDrafts,
  madisonSmsDraftEdits,
  madisonEmailDrafts,
  focusPoints,
  gmailThreadMeta,
} from "../drizzle/schema";
import { retrySmsDraft } from "./madisonSmsAgent";
import { and, desc, eq, getTableColumns, gte, inArray, isNull, isNotNull, like, lte, ne, notInArray, or, sql } from "drizzle-orm";
import { samePhone10 } from "./leads/phone10";
import { sameCleanerPhone } from "./cleanerPhoneMatch";
import { orderChannelFeed } from "./opsChannelFeedOrder";
import { transcribeAudio } from "./_core/voiceTranscription";
import { sendSms } from "./openphone";
import { sendGmailReply, getInboxEmailAddress } from "./gmailService";
import { keepLatestEmailThreadPerSender } from "./utils/emailInbox";
import { ENV } from "./_core/env";
import { broadcastOpsUpdate } from "./sseBroadcast";
import { markReactivationContactBooked } from "./campaignRouter";
import { getAgentFromRequest } from "./_core/agentAuth";
import { personNamed, reminderOwnerKey } from "./maya/remindersAndTeams";
import { clearTyping, markTyping, PERSON_TYPING_MS, typersFor } from "./chatTyping";
import { liveCallsFor } from "./maya/liveCalls";
import * as slackChat from "./commandChatSlack";
import * as staffCalls from "./staffCalls";
import { THREADS_MAX_WINDOW_DAYS, allReadMarks, followKey, followedReplies, latestReplyId, loadThreadsInbox, readKey, saveThreadMark, threadReadMark } from "./threadsInbox";
import * as boardRooms from "./boardRooms";
import { BOARD_TEAM_ROSTER } from "../shared/boardTeams";
import { THREAD_TEAMMATE_KEY, threadTeammateLine } from "../shared/threadTeammates";
import * as boardRouting from "./boardRouting";
import { boardAgentLine, boardCardLine, boardNoteLine } from "./boardAgentLines";
import { MAX_BOARD_CARD_NOTE, applyBoardCardAction } from "./boardCardActions";

const MAX_MANUAL_BOOKING_DOLLARS = Math.floor(Number.MAX_SAFE_INTEGER / 100);
import { invokeLLM } from "./_core/llm";
import { buildSystemPrompt } from "./csReplyStream";
import { computeSessionSummary } from "./sessionSummary";
import { appendCsOutboundMessage } from "./sms/appendCsOutboundMessage";
import { sharedRead } from "./commandChatInboxShared";
import { feedChangesSince } from "./boardFeedVersions";
import { liveBoardUpdatesOn } from "./liveBoardUpdates";
// ── helpers ───────────────────────────────────────────────────────────────────


function todayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Map cleanerJob.jobStatus + flagged to the UI priority bucket */
function toPriorityStatus(jobStatus: string | null | undefined, flagged?: number | null): "issue" | "soon" | "progress" | "complete" | "assigned" {
  if (flagged === 1) return "issue"; // manually flagged always surfaces at top
  if (!jobStatus) return "assigned";
  if (jobStatus === "issue_at_property") return "issue";
  if (jobStatus === "completed") return "complete";
  if (jobStatus === "in_progress" || jobStatus === "arrived") return "progress";
  if (jobStatus === "on_the_way" || jobStatus === "running_late") return "soon";
  return "assigned";
}

/** Derive a human-readable time from serviceDateTime */
function formatTime(serviceDateTime: string | null | undefined): string {
  if (!serviceDateTime) return "";
  try {
    return new Date(serviceDateTime).toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZone: "America/New_York",
    });
  } catch {
    return "";
  }
}

/**
 * Deactivate the active ops_chat_messages card for a madison_sms_draft.
 * Sets cardStatus = 'dismissed' so the activeDedupKey generated column becomes NULL,
 * freeing the unique index slot for the next inbound message from the same session.
 */
export async function deactivateOpsSmsCard(draftId: number): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    await db.execute(
      sql`UPDATE ops_chat_messages
          SET cardStatus = 'dismissed', activeDedupKey = NULL
          WHERE quickAction = 'madison_sms_draft'
            AND JSON_EXTRACT(metadata, '$.draftId') = ${draftId}
            AND cardStatus = 'active'`
    );
  } catch (err) {
    console.error('[deactivateOpsSmsCard] failed for draftId', draftId, err);
  }
}

/** Delete the presentation card for a Madison SMS draft after human dismissal. */
export async function deleteOpsSmsCard(draftId: number): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    await db.execute(
      sql`DELETE FROM ops_chat_messages
          WHERE quickAction = 'madison_sms_draft'
            AND JSON_EXTRACT(metadata, '$.draftId') = ${draftId}`
    );
  } catch (err) {
    console.error('[deleteOpsSmsCard] failed for draftId', draftId, err);
  }
}


/**
 * Deactivate the active ops_chat_messages card for a madison_email_draft.
 */
export async function deactivateOpsEmailCard(draftId: number): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    await db.execute(
      sql`UPDATE ops_chat_messages
          SET cardStatus = 'dismissed', activeDedupKey = NULL
          WHERE quickAction = 'madison_email_draft'
            AND JSON_EXTRACT(metadata, '$.draftId') = ${draftId}
            AND cardStatus = 'active'`
    );
  } catch (err) {
    console.error('[deactivateOpsEmailCard] failed for draftId', draftId, err);
  }
}
// ── router ────────────────────────────────────────────────────────────────────
// In-memory typing presence store (ephemeral, no DB needed): ./chatTyping, shared with the AI teammates.

// ── Shared unresolved-Madison-cards helper ───────────────────────────────────
// Single source of truth for both getUnresolvedMadisonCount and getFocusCards.
// No .limit() — queries exact rows by draft ID so counts can never drift.
async function getUnresolvedMadisonCards(db: NonNullable<Awaited<ReturnType<typeof getDb>>>) {
  // ── SMS drafts: JOIN to madisonSmsDrafts, exclude completed drafts ──────────
  // Mirrors listChannelMessages exactly: hide cards whose draft is SENT, DISMISSED,
  // or DELIVERED. cardStatus = 'active' ensures only the current actionable card
  // per draft is returned (no historical duplicates).
  const smsCards = await db
    .select({
      id: opsChatMessages.id,
      cleanerJobId: opsChatMessages.cleanerJobId,
      channel: opsChatMessages.channel,
      authorName: opsChatMessages.authorName,
      authorRole: opsChatMessages.authorRole,
      body: opsChatMessages.body,
      mediaUrl: opsChatMessages.mediaUrl,
      quickAction: opsChatMessages.quickAction,
      metadata: opsChatMessages.metadata,
      replyToId: opsChatMessages.replyToId,
      replyToBody: opsChatMessages.replyToBody,
      replyToAuthor: opsChatMessages.replyToAuthor,
      dmThread: opsChatMessages.dmThread,
      threadParentId: opsChatMessages.threadParentId,
      createdAt: opsChatMessages.createdAt,
      sessionId: opsChatMessages.sessionId,
      lastActivityAt: opsChatMessages.lastActivityAt,
      cardStatus: opsChatMessages.cardStatus,
      activeDedupKey: opsChatMessages.activeDedupKey,
    })
    .from(opsChatMessages)
    .innerJoin(
      madisonSmsDrafts,
      and(
        eq(
          sql`CAST(JSON_UNQUOTE(JSON_EXTRACT(${opsChatMessages.metadata}, '$.draftId')) AS UNSIGNED)`,
          madisonSmsDrafts.id
        ),
        notInArray(madisonSmsDrafts.status, ['SENT', 'DISMISSED', 'DELIVERED'])
      )
    )
    .where(and(
      eq(opsChatMessages.channel, 'command'),
      eq(opsChatMessages.quickAction as any, 'madison_sms_draft'),
      eq(opsChatMessages.cardStatus as any, 'active'),
      sql`JSON_VALID(${opsChatMessages.metadata}) = 1`
    ));

  // ── Email drafts: same JOIN pattern, exclude SENT or DISMISSED ──────────────
  // listChannelMessages uses SENT | DISMISSED for email (no DELIVERED status).
  const emailCards = await db
    .select({
      id: opsChatMessages.id,
      cleanerJobId: opsChatMessages.cleanerJobId,
      channel: opsChatMessages.channel,
      authorName: opsChatMessages.authorName,
      authorRole: opsChatMessages.authorRole,
      body: opsChatMessages.body,
      mediaUrl: opsChatMessages.mediaUrl,
      quickAction: opsChatMessages.quickAction,
      metadata: opsChatMessages.metadata,
      replyToId: opsChatMessages.replyToId,
      replyToBody: opsChatMessages.replyToBody,
      replyToAuthor: opsChatMessages.replyToAuthor,
      dmThread: opsChatMessages.dmThread,
      threadParentId: opsChatMessages.threadParentId,
      createdAt: opsChatMessages.createdAt,
      sessionId: opsChatMessages.sessionId,
      lastActivityAt: opsChatMessages.lastActivityAt,
      cardStatus: opsChatMessages.cardStatus,
      activeDedupKey: opsChatMessages.activeDedupKey,
    })
    .from(opsChatMessages)
    .innerJoin(
      madisonEmailDrafts,
      and(
        eq(
          sql`CAST(JSON_UNQUOTE(JSON_EXTRACT(${opsChatMessages.metadata}, '$.draftId')) AS UNSIGNED)`,
          madisonEmailDrafts.id
        ),
        notInArray(madisonEmailDrafts.status, ['SENT', 'DISMISSED'])
      )
    )
    .where(and(
      eq(opsChatMessages.channel, 'command'),
      eq(opsChatMessages.quickAction as any, 'madison_email_draft'),
      eq(opsChatMessages.cardStatus as any, 'active'),
      sql`JSON_VALID(${opsChatMessages.metadata}) = 1`
    ));

  // ── Call summaries: active + actedBy missing/null/empty (preserves old JS catch behavior) ──
  const callCards = await db.select().from(opsChatMessages).where(and(
    eq(opsChatMessages.channel, 'command'),
    eq(opsChatMessages.quickAction as any, 'madison_call_summary'),
    eq(opsChatMessages.cardStatus as any, 'active'),
    sql`(
      JSON_VALID(${opsChatMessages.metadata}) = 0
      OR JSON_UNQUOTE(JSON_EXTRACT(${opsChatMessages.metadata}, '$.actedBy')) IS NULL
      OR JSON_UNQUOTE(JSON_EXTRACT(${opsChatMessages.metadata}, '$.actedBy')) = ''
    )`
  ));

  return { smsCards, emailCards, callCards };
}

// Command Chat, Slack-style basics (owner-approved 2026-12-12): who is asking, worked out on the server.
async function slackChatContext(ctx: { opsCaller: { id: string; name: string; isOwner: boolean; email?: string }; req: Parameters<typeof getAgentFromRequest>[0] }) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  const identity = await slackChat.resolveChatIdentity(db, ctx.opsCaller, () => getAgentFromRequest(ctx.req));
  return { db, identity };
}
/** A staff call's line ("📞 Call · 12 min") was added to a private conversation: the same private live update as a sent
 * message (never who or what). */
function staffCallLinePosted() {
  broadcastOpsUpdate("new_message", { channel: "dm" });
}
/** AI teammates calling office staff (./maya/teammateCalls): the live pieces, and its errors as the page's. */
async function teammateCallAction<T>(run: (calls: typeof import("./maya/teammateCalls"), deps: Awaited<ReturnType<typeof import("./maya/teammateCalls")["liveTeammateCallDeps"]>>) => Promise<T>): Promise<T> {
  const calls = await import("./maya/teammateCalls");
  try {
    return await run(calls, await calls.liveTeammateCallDeps());
  } catch (error) {
    if (error instanceof calls.TeammateCallError) throw new TRPCError({ code: error.code, message: error.message });
    throw error;
  }
}
async function slackChatAction<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof slackChat.ChatActionError) throw new TRPCError({ code: error.code, message: error.message });
    throw error;
  }
}

/** How long an unanswered Super Alert keeps popping up (owner-approved 2026-12-23). */
export const SUPER_ALERT_SHOW_MS = 24 * 60 * 60 * 1000;

/** A channel's board feed (the newest 500 messages, oldest first), built exactly as opsChat.listChannelMessages always has. */
async function buildChannelFeed(channel: string) {
      const db = await getDb();
      if (!db) return [];

      // Active madison_sms_draft cards sort by lastActivityAt so they resurface
      // when a customer replies. Everything else keeps its original createdAt order.
      const sortKey = sql<number>`CASE
            WHEN ${opsChatMessages.quickAction} = 'madison_sms_draft'
             AND ${opsChatMessages.cardStatus} = 'active'
            THEN COALESCE(${opsChatMessages.lastActivityAt}, UNIX_TIMESTAMP(${opsChatMessages.createdAt}) * 1000)
            ELSE UNIX_TIMESTAMP(${opsChatMessages.createdAt}) * 1000
          END`;
      // Load speed: the same 500 messages in the same order, without sorting the whole channel. Only active
      // draft cards can rank above their creation time, so the top 500 by sortKey always lies within all active
      // draft cards plus the newest (500 + their count) messages by createdAt (an indexed read). The order is
      // then applied with the identical SQL expression.
      const columns = { ...getTableColumns(opsChatMessages), sortKey };
      const activeDraftCards = await db.select(columns).from(opsChatMessages).where(and(
        eq(opsChatMessages.channel, channel),
        eq(opsChatMessages.quickAction, "madison_sms_draft"),
        eq(opsChatMessages.cardStatus, "active"),
      ));
      const newest = await db.select(columns).from(opsChatMessages)
        .where(eq(opsChatMessages.channel, channel))
        .orderBy(desc(opsChatMessages.createdAt), desc(opsChatMessages.id))
        .limit(500 + activeDraftCards.length);
      const msgs = orderChannelFeed([...activeDraftCards, ...newest], 500);

      // Count thread replies per parent message
      const rootMsgs = msgs.filter(m => !m.threadParentId);
      const rootIds = rootMsgs.map(m => m.id);
      const replyCounts: Record<number, number> = {};
      // Command Chat polish (owner-approved 2026-12-12): who replied and when, for the "3 replies · last reply" line.
      let replySummaries = new Map<number, slackChat.ThreadReplySummary>();
      if (rootIds.length > 0) {
        const replyRows = await db
          .select({ threadParentId: opsChatMessages.threadParentId, authorName: opsChatMessages.authorName, createdAt: opsChatMessages.createdAt })
          .from(opsChatMessages)
          .where(
            and(
              eq(opsChatMessages.channel, channel),
              inArray(opsChatMessages.threadParentId, rootIds)
            )
          );
        for (const r of replyRows) {
          if (r.threadParentId) replyCounts[r.threadParentId] = (replyCounts[r.threadParentId] ?? 0) + 1;
        }
        replySummaries = slackChat.threadReplySummaries(replyRows);
      }

      // Fetch parent message body/author for thread replies so the main feed
      // can show a "replied to X" context pill without a second round-trip.
      const threadReplyMsgs = msgs.filter(m => m.threadParentId);
      const parentIds = Array.from(new Set(threadReplyMsgs.map(m => m.threadParentId!).filter(Boolean)));
      const parentMap = new Map<number, { body: string; authorName: string }>();
      if (parentIds.length > 0) {
        const parents = await db
          .select({ id: opsChatMessages.id, body: opsChatMessages.body, authorName: opsChatMessages.authorName })
          .from(opsChatMessages)
          .where(inArray(opsChatMessages.id, parentIds));
        for (const p of parents) parentMap.set(p.id, { body: p.body, authorName: p.authorName });
      }

      // ── Filter out completed Madison cards ─────────────────────────────────
      // SMS draft cards: hide if the draft has been SENT or DISMISSED
      // Email draft cards: same filter against madisonEmailDrafts
      // Call summary cards: hide if actedBy is set in metadata (dismissed/called/texted)
      // All card types remain fully visible in the Debrief page (getDebriefCards).

      // SMS drafts
      const smsCardMsgs = msgs.filter(m => m.quickAction === 'madison_sms_draft');
      const smsCardDraftIds: number[] = [];
      for (const m of smsCardMsgs) {
        try { const meta = JSON.parse(m.metadata ?? '{}'); if (meta.draftId) smsCardDraftIds.push(meta.draftId); } catch { /* ignore */ }
      }
      const completedSmsDraftIds = new Set<number>();
      if (smsCardDraftIds.length > 0) {
        const draftRows = await db
          .select({ id: madisonSmsDrafts.id, status: madisonSmsDrafts.status })
          .from(madisonSmsDrafts)
          .where(inArray(madisonSmsDrafts.id, smsCardDraftIds));
        for (const d of draftRows) {
          if (d.status === 'SENT' || d.status === 'DISMISSED' || d.status === 'DELIVERED') {
            completedSmsDraftIds.add(d.id);
          }
        }
      }

      // Email drafts
      const emailCardMsgs = msgs.filter(m => m.quickAction === 'madison_email_draft');
      const emailCardDraftIds: number[] = [];
      for (const m of emailCardMsgs) {
        try { const meta = JSON.parse(m.metadata ?? '{}'); if (meta.draftId) emailCardDraftIds.push(meta.draftId); } catch { /* ignore */ }
      }
      const completedEmailDraftIds = new Set<number>();
      if (emailCardDraftIds.length > 0) {
        const emailDraftRows = await db
          .select({ id: madisonEmailDrafts.id, status: madisonEmailDrafts.status })
          .from(madisonEmailDrafts)
          .where(inArray(madisonEmailDrafts.id, emailCardDraftIds));
        for (const d of emailDraftRows) {
          if (d.status === 'SENT' || d.status === 'DISMISSED') {
            completedEmailDraftIds.add(d.id);
          }
        }
      }

      const filteredMsgs = msgs.filter(m => {
        if (m.quickAction === 'madison_sms_draft') {
          try {
            const meta = JSON.parse(m.metadata ?? '{}');
            return !completedSmsDraftIds.has(meta.draftId);
          } catch { return true; }
        }
        if (m.quickAction === 'madison_email_draft') {
          try {
            const meta = JSON.parse(m.metadata ?? '{}');
            return !completedEmailDraftIds.has(meta.draftId);
          } catch { return true; }
        }
        if (m.quickAction === 'madison_call_summary') {
          try {
            const meta = JSON.parse(m.metadata ?? '{}');
            return !meta.actedBy; // hide once acted on (called, texted, or dismissed)
          } catch { return true; }
        }
        return true;
      });

      return filteredMsgs.reverse().map((m) => ({
        id: m.id,
        ts: m.createdAt.getTime(),
        from: m.authorName,
        role: m.authorRole,
        body: m.body,
        mediaUrl: m.mediaUrl,
        quickAction: m.quickAction,
        // Edited/deleted messages: the private copy of earlier wording never leaves the server.
        metadata: slackChat.publicChatMetadata(m.metadata),
        replyToId: m.replyToId ?? null,
        replyToBody: m.replyToBody ?? null,
        replyToAuthor: m.replyToAuthor ?? null,
        cleanerJobId: m.cleanerJobId ?? null,
        threadParentId: m.threadParentId ?? null,
        threadParentBody: m.threadParentId ? (parentMap.get(m.threadParentId)?.body ?? null) : null,
        threadParentFrom: m.threadParentId ? (parentMap.get(m.threadParentId)?.authorName ?? null) : null,
        replyCount: m.threadParentId ? 0 : (replyCounts[m.id] ?? 0),
        lastReplyAt: m.threadParentId ? null : (replySummaries.get(m.id)?.lastReplyAt ?? null),
        replyAuthors: m.threadParentId ? [] : (replySummaries.get(m.id)?.authors ?? []),
        lastActivityAt: (m as any).lastActivityAt ?? null,
      }));
}

/** One shared copy per channel for every open board (owner, 2026-12-28: database cost); see ./commandChatInboxShared. */
function sharedChannelFeed(channel: string) {
  return sharedRead("board", `opsChat.listChannelMessages:${channel}`, () => buildChannelFeed(channel));
}

export const opsChatRouter = router({
  /** Command Chat's team-availability icon (owner, 2026-12-16): days off / available / start times read from cleaners'
   * texts in the last 14 days, newest first. Read-only. */
  teamAvailabilityNotes: opsChatProcedure.query(async () => {
    const db = await (await import("./db")).getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable." });
    return (await import("./instinct/cleanerNotices")).listTeamAvailabilityNotes(db);
  }),
  // ── Command Chat, Slack-style basics (owner-approved 2026-12-12) ─────────────────────────────────────────
  /** Who the page is signed in as, for showing Edit/Delete and the private-message list. */
  chatIdentity: opsChatProcedure.query(async ({ ctx }) => {
    const { identity } = await slackChatContext(ctx);
    return { name: identity.name, names: identity.names, key: identity.key, canModerate: identity.canModerate };
  }),
  editChatMessage: opsChatProcedure
    .input(z.object({ messageId: z.number().int().positive(), body: z.string().max(4000) }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      const changed = await slackChat.editChatMessage(db, identity, input);
      broadcastOpsUpdate("new_message", { channel: changed.channel ?? "dm", threadParentId: changed.threadParentId ?? undefined });
      return { id: changed.id, body: changed.body, editedAt: changed.editedAt };
    })),
  deleteChatMessage: opsChatProcedure
    .input(z.object({ messageId: z.number().int().positive() }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      const changed = await slackChat.deleteChatMessage(db, identity, input);
      broadcastOpsUpdate("new_message", { channel: changed.channel ?? "dm", threadParentId: changed.threadParentId ?? undefined });
      return { id: changed.id };
    })),
  searchTeamChat: opsChatProcedure
    // `board` (owner, 2026-12-28): the board the search was started on, so its own messages are found too.
    .input(z.object({ query: z.string().max(100), board: z.enum(boardRooms.BOARD_ROOM_KEYS).optional() }))
    .query(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      return slackChat.searchTeamChat(db, identity, input);
    })),
  directMessageInbox: opsChatProcedure.query(({ ctx }) => slackChatAction(async () => {
    const { db, identity } = await slackChatContext(ctx);
    return slackChat.directMessageInbox(db, identity);
  })),
  directMessageConversation: opsChatProcedure
    .input(z.object({ withKey: z.string().min(1).max(320) }))
    .query(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      return slackChat.directMessageConversation(db, identity, input);
    })),
  sendDirectMessage: opsChatProcedure
    .input(z.object({ toKey: z.string().min(1).max(320), body: z.string().max(4000), mediaUrl: z.string().max(8000).optional(), replyToId: z.number().int().positive().optional() }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      const sent = await slackChat.sendDirectMessage(db, identity, input);
      // Private: the live update only says "a private message changed", never who or what.
      broadcastOpsUpdate("new_message", { channel: "dm" });
      return sent;
    })),
  toggleDirectMessageReaction: opsChatProcedure
    .input(z.object({ messageId: z.number().int().positive(), emoji: z.string().min(1).max(8) }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      const result = await slackChat.toggleDirectMessageReaction(db, identity, input);
      broadcastOpsUpdate("new_message", { channel: "dm" });
      return result;
    })),
  markDirectMessagesRead: opsChatProcedure
    .input(z.object({ withKey: z.string().min(1).max(320), lastMessageId: z.number().int().positive() }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      return slackChat.markDirectMessagesRead(db, identity, input);
    })),
  // ── Part 2 (owner-approved 2026-12-12): "New messages" line, "Seen by", files, several pins ────────────────
  commandReadState: opsChatProcedure.query(({ ctx }) => slackChatAction(async () => {
    const { db, identity } = await slackChatContext(ctx);
    return slackChat.channelReadState(db, identity);
  })),
  markCommandRead: opsChatProcedure
    .input(z.object({ lastMessageId: z.number().int().positive() }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      return slackChat.markChannelRead(db, identity, input);
    })),
  // ── Baseboard boards (owner, 2026-12-18): new-message numbers in the sidebar, read position per board ────────
  boardUnreadCounts: opsChatProcedure.query(({ ctx }) => slackChatAction(async () => {
    const { db, identity } = await slackChatContext(ctx);
    return boardRooms.boardUnreadCounts(db, identity);
  })),
  markBoardRead: opsChatProcedure
    .input(z.object({ channel: z.enum(boardRooms.BOARD_ROOM_KEYS), lastMessageId: z.number().int().positive() }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      return slackChat.markChannelRead(db, identity, { lastMessageId: input.lastMessageId }, input.channel);
    })),
  // Owner, 2026-12-18: where you stopped reading a board, for its "new since you were away" notice. Read only.
  boardReadState: opsChatProcedure
    .input(z.object({ channel: z.enum(boardRooms.BOARD_ROOM_KEYS) }))
    .query(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      const { lastReadMessageId } = await slackChat.channelReadState(db, identity, input.channel);
      return { lastReadMessageId };
    })),
  // Board routing (owner-approved 2026-12-18): which board each Command Chat card is on; escalate to and resolve in
  // Command Chat. Reads saved choices at once; never sends or changes a message.
  boardRouting: opsChatProcedure
    .input(z.object({
      messageIds: z.array(z.number().int().positive()).max(600),
      teamSessionIds: z.array(z.number().int().positive()).max(300),
    }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      return boardRouting.routeFeed(db, input);
    }),
  // Maya's line (owner, 2026-12-18): a small AI writes the line above each board task card. It never changes a task or sends
  // anything; null while the line is being written. Written once and saved in board_agent_lines (owner-approved 2026-12-19).
  boardAgentLine: opsChatProcedure
    .input(z.object({ taskId: z.number().int().positive(), status: z.string(), agent: z.string().trim().min(1).optional() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      return boardAgentLine(db, input);
    }),
  // Card redesign (owner-approved 2026-12-18): every agent's line on every other board card, written by AI once and saved.
  boardCardLine: opsChatProcedure
    .input(z.object({ messageId: z.number().int().positive(), status: z.string(), agent: z.string().trim().min(1) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      return boardCardLine(db, input);
    }),
  // Card redesign (owner-approved 2026-12-18): the line on a board card that has no message of its own (escalations, cards
  // waiting for a board, lead moments), written by AI once and saved; cardId names the card (owner-approved 2026-12-19).
  boardNoteLine: opsChatProcedure
    .input(z.object({ subject: z.string().trim().min(1), status: z.string(), agent: z.string().trim().min(1), phone: z.string().trim().nullish(), since: z.number().positive().nullish(), cardId: z.string().trim().nullish() }))
    .query(async ({ input }) => boardNoteLine(input, await getDb())),
  // Card redesign (owner-approved 2026-12-18): Claim / Take over / Mark done on board cards. Saved inside the card's own
  // message (metadata.boardCard) under the signed-in person's chat name. Never deletes a card, never changes cardStatus,
  // never sends anything.
  boardCardAction: opsChatProcedure
    .input(z.object({ messageId: z.number().int().positive(), action: z.enum(["claim", "take_over", "done"]), note: z.string().max(MAX_BOARD_CARD_NOTE).optional() }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      const result = await applyBoardCardAction(db, { messageId: input.messageId, action: input.action, actor: identity.name, note: input.note ?? null });
      // "task_update": open boards reload their cards (the same refresh a task claim uses).
      if (result.ok) broadcastOpsUpdate("task_update", { channel: "command" });
      return result;
    })),
  escalateConversation: opsChatProcedure
    .input(z.object({ key: z.string().regex(boardRouting.CONVERSATION_KEY_PATTERN).max(191), reason: z.string().trim().min(1).max(255) }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      return boardRouting.escalateConversation(db, input.key, identity.name, input.reason);
    })),
  resolveConversation: opsChatProcedure
    .input(z.object({ key: z.string().regex(boardRouting.CONVERSATION_KEY_PATTERN).max(191), board: z.enum(boardRouting.SORTABLE_BOARDS).optional() }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      return boardRouting.resolveConversation(db, input.key, identity.name, input.board ?? null);
    })),
  directMessageSeen: opsChatProcedure
    .input(z.object({ withKey: z.string().min(1).max(320) }))
    .query(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      return { theirLastReadId: await slackChat.directMessageTheirReadId(db, identity, input.withKey) };
    })),
  // ── Calls between office staff, like Slack huddles (owner-approved 2026-12-25; ./staffCalls) ──────────────
  /** Whether calls are on, calls ringing for me, and my own call. Checked every few seconds by the page. */
  staffCallState: opsChatProcedure.query(({ ctx }) => slackChatAction(async () => {
    const { db, identity } = await slackChatContext(ctx);
    const state = await staffCalls.staffCallState({ db, onLinePosted: staffCallLinePosted }, identity);
    // AI teammates calling (owner-approved 2026-12-26, ./maya/teammateCalls): their calls ring in the same popup.
    const teammate = await teammateCallAction((calls, deps) => calls.teammateCallState(deps, identity))
      .catch(() => ({ incoming: [], taken: [] as Array<{ callId: string; teammate: string; byName: string }> }));
    return {
      ...state,
      incoming: [...state.incoming.map((ring) => ({ ...ring, about: null as string | null, teammate: false })), ...teammate.incoming.map((ring) => ({ ...ring, about: ring.about as string | null }))],
      teammateTaken: teammate.taken,
      teammateCalls: Boolean(process.env.VAPI_PUBLIC_KEY),
    };
  })),
  startStaffCall: opsChatProcedure
    .input(z.object({ toKey: z.string().min(1).max(320) }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      return staffCalls.startStaffCall({ db, onLinePosted: staffCallLinePosted }, identity, input);
    })),
  answerStaffCall: opsChatProcedure
    .input(z.object({ callId: z.string().min(1).max(80) }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      return staffCalls.answerStaffCall({ db, onLinePosted: staffCallLinePosted }, identity, input);
    })),
  declineStaffCall: opsChatProcedure
    .input(z.object({ callId: z.string().min(1).max(80) }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      return staffCalls.declineStaffCall({ db, onLinePosted: staffCallLinePosted }, identity, input);
    })),
  leaveStaffCall: opsChatProcedure
    .input(z.object({ callId: z.string().min(1).max(80) }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      return staffCalls.leaveStaffCall({ db, onLinePosted: staffCallLinePosted }, identity, input);
    })),
  // ── AI teammates calling office staff (owner-approved 2026-12-26; ./maya/teammateCalls) ───────────────────
  answerTeammateCall: opsChatProcedure
    .input(z.object({ callId: z.string().min(1).max(80) }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { identity } = await slackChatContext(ctx);
      return teammateCallAction((calls, deps) => calls.answerTeammateCall(deps, identity, input.callId));
    })),
  declineTeammateCall: opsChatProcedure
    .input(z.object({ callId: z.string().min(1).max(80) }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { identity } = await slackChatContext(ctx);
      return teammateCallAction((calls, deps) => calls.declineTeammateCall(deps, identity, input.callId));
    })),
  endTeammateCall: opsChatProcedure
    .input(z.object({ callId: z.string().min(1).max(80), heard: z.array(z.string().max(1000)).max(20).default([]) }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { identity } = await slackChatContext(ctx);
      return teammateCallAction((calls, deps) => calls.endTeammateCall(deps, identity, input.callId, input.heard));
    })),
  /** PDF, Word, Excel, CSV and text files up to 12 MB, stored like photos. */
  uploadChatFile: opsChatProcedure
    .input(z.object({ filename: z.string().min(1).max(255), dataBase64: z.string().max(17 * 1024 * 1024) }))
    .mutation(({ input }) => slackChatAction(async () => {
      const buffer = Buffer.from(input.dataBase64, "base64");
      const plan = slackChat.chatFileStoragePlan({ filename: input.filename, byteLength: buffer.byteLength }, Date.now(), Math.random().toString(36).slice(2, 10));
      const { url } = await storagePut(plan.key, buffer, plan.contentType);
      return { url, name: plan.name, size: buffer.byteLength };
    })),
  listCommandPins: opsChatProcedure.query(async () => {
    const db = await getDb();
    if (!db) return [];
    return slackChat.listChannelPins(db);
  }),
  addCommandPin: opsChatProcedure
    .input(z.object({ body: z.string().max(2000).optional(), messageId: z.number().int().positive().optional() }))
    .mutation(({ ctx, input }) => slackChatAction(async () => {
      const { db, identity } = await slackChatContext(ctx);
      return slackChat.addChannelPin(db, identity, input);
    })),
  removeCommandPin: opsChatProcedure
    .input(z.object({ pinId: z.number().int().positive() }))
    .mutation(({ input }) => slackChatAction(async () => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      return slackChat.removeChannelPin(db, input);
    })),

  /**
   * List all cleaner jobs for today, grouped by priority status.
   * Returns the minimal shape needed for the left-panel job list.
   */
  listTodayJobs: opsChatProcedure.query(async () => {
    const db = await getDb();
    if (!db) return [];

    const today = todayDateString();
    const rows = await db
      .select({
        id: cleanerJobs.id,
        cleanerName: cleanerJobs.cleanerName,
        teamName: cleanerJobs.teamName,
        customerName: cleanerJobs.customerName,
        jobAddress: cleanerJobs.jobAddress,
        serviceType: cleanerJobs.serviceType,
        jobRevenue: cleanerJobs.jobRevenue,
        jobStatus: cleanerJobs.jobStatus,
        issueNote: cleanerJobs.issueNote,
        serviceDateTime: cleanerJobs.serviceDateTime,
        bookingStatus: cleanerJobs.bookingStatus,
        customerNotes: cleanerJobs.customerNotes,
        staffNotes: cleanerJobs.staffNotes,
        flagged: cleanerJobs.flagged,
        adminNotes: cleanerJobs.adminNotes,
        cleanerProfileId: cleanerJobs.cleanerProfileId,
        photoSubmitted: cleanerJobs.photoSubmitted,
      })
      .from(cleanerJobs)
      .where(and(eq(cleanerJobs.jobDate, today), ne(cleanerJobs.bookingStatus, "rescheduled"), ne(cleanerJobs.bookingStatus, "cancelled")))
      .orderBy(cleanerJobs.serviceDateTime);

    // Fetch flaggedAt for open flags so the frontend can show escalation timers
    const flaggedJobIds = rows.filter(r => r.flagged === 1).map(r => r.id);
    let flaggedAtMap: Record<number, number> = {};
    if (flaggedJobIds.length > 0) {
      const flags = await db
        .select({ cleanerJobId: issueFlags.cleanerJobId, flaggedAt: issueFlags.flaggedAt })
        .from(issueFlags)
        .where(
          and(
            isNull(issueFlags.resolvedAt),
            or(...flaggedJobIds.map(id => eq(issueFlags.cleanerJobId, id)))
          )
        )
        .orderBy(desc(issueFlags.flaggedAt));
      for (const f of flags) {
        if (f.cleanerJobId && !flaggedAtMap[f.cleanerJobId]) {
          flaggedAtMap[f.cleanerJobId] = f.flaggedAt;
        }
      }
    }

    // Fetch unread ops-chat message counts per job
    const jobIds = rows.map((r) => r.id);
    let msgCounts: Record<number, number> = {};
    if (jobIds.length > 0) {
      // Count all ops chat messages per job (simple approach — no read tracking yet)
      const msgs = await db
        .select({ cleanerJobId: opsChatMessages.cleanerJobId })
        .from(opsChatMessages)
        .where(
          or(...jobIds.map((id) => eq(opsChatMessages.cleanerJobId, id)))
        );
      for (const m of msgs) {
        if (m.cleanerJobId) {
          msgCounts[m.cleanerJobId] = (msgCounts[m.cleanerJobId] ?? 0) + 1;
        }
      }
    }

    return rows.map((r) => ({
      id: r.id,
      title: r.customerName ?? r.jobAddress ?? "Job",
      client: r.customerName ?? "",
      team: r.teamName ?? r.cleanerName,
      address: r.jobAddress ?? "",
      serviceType: r.serviceType ?? "",
      price: r.jobRevenue ? `$${r.jobRevenue}` : "",
      time: formatTime(r.serviceDateTime),
      serviceDateTime: r.serviceDateTime,
      status: toPriorityStatus(r.jobStatus, r.flagged),
      jobStatus: r.jobStatus,
      issueNote: r.issueNote ?? null,
      flagged: r.flagged === 1,
      flaggedAt: r.flagged === 1 ? (flaggedAtMap[r.id] ?? null) : null,
      messageCount: msgCounts[r.id] ?? 0,
      cleanerProfileId: r.cleanerProfileId,
      photoSubmitted: r.photoSubmitted === 1,
    }));
  }),

  /**
   * Full job detail: job info + live timeline + thread (ops messages + SMS replies).
   */
  getJobDetail: opsChatProcedure
    .input(z.object({ jobId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return null;

      const [job] = await db
        .select()
        .from(cleanerJobs)
        .where(eq(cleanerJobs.id, input.jobId))
        .limit(1);

      if (!job) return null;

      // Cleaner profile for phone
      const [profile] = await db
        .select({ phone: cleanerProfiles.phone, name: cleanerProfiles.name })
        .from(cleanerProfiles)
        .where(eq(cleanerProfiles.id, job.cleanerProfileId))
        .limit(1);

      // Live timeline: status history + field mgmt log + photos
      const statusHistory = await db
        .select()
        .from(jobStatusHistory)
        .where(eq(jobStatusHistory.cleanerJobId, input.jobId))
        .orderBy(jobStatusHistory.changedAt);

      const fmLog = await db
        .select()
        .from(fieldMgmtLog)
        .where(eq(fieldMgmtLog.cleanerJobId, input.jobId))
        .orderBy(fieldMgmtLog.firedAt);

      const photos = await db
        .select()
        .from(jobPhotos)
        .where(eq(jobPhotos.cleanerJobId, input.jobId))
        .orderBy(jobPhotos.createdAt);

      // Open issue flag (for resolve button)
      const openFlags = await db
        .select({ id: issueFlags.id, note: issueFlags.issueNote, flaggedByName: issueFlags.flaggedByName })
        .from(issueFlags)
        .where(and(eq(issueFlags.cleanerJobId, input.jobId), isNull(issueFlags.resolvedAt)))
        .orderBy(desc(issueFlags.id))
        .limit(1);
      const openFlag = openFlags[0] ?? null;
      // Thread: ops chat messages + inbound SMS replies
      const opsMessages = await db
        .select()
        .from(opsChatMessages)
        .where(eq(opsChatMessages.cleanerJobId, input.jobId))
        .orderBy(opsChatMessages.createdAt);

      const smsReplies = await db
        .select()
        .from(jobSmsReplies)
        .where(eq(jobSmsReplies.cleanerJobId, input.jobId))
        .orderBy(jobSmsReplies.receivedAt);

      // Merge timeline events into a unified sorted list
      type TimelineEvent = {
        id: string;
        ts: number;
        type: "arrival" | "photo" | "issue" | "schedule" | "complete";
        text: string;
      };

      const timeline: TimelineEvent[] = [];

      // Status history — team field events only
      const cleanerFirstName = job.cleanerName?.split(" ")[0] ?? "Team";
      for (const sh of statusHistory) {
        const statusLabels: Record<string, string> = {
          on_the_way:        `${cleanerFirstName} is on the way`,
          arrived:           `${cleanerFirstName} checked in on site`,
          running_late:      `${cleanerFirstName} running late`,
          in_progress:       `${cleanerFirstName} started the job`,
          completed:         `${cleanerFirstName} marked job complete`,
          issue_at_property: `Issue flagged at property`,
        };
        const type: TimelineEvent["type"] =
          sh.status === "arrived"           ? "arrival"
          : sh.status === "completed"       ? "complete"
          : sh.status === "issue_at_property" ? "issue"
          : "schedule";
        timeline.push({
          id: `sh-${sh.id}`,
          ts: sh.changedAt.getTime(),
          type,
          text: statusLabels[sh.status] ?? sh.status,
        });
      }

      // Photos — grouped by minute to show count
      const photoGroups = new Map<string, { ts: number; count: number }>();
      for (const p of photos) {
        const key = new Date(p.createdAt).toISOString().slice(0, 16);
        const g = photoGroups.get(key);
        if (g) { g.count++; } else { photoGroups.set(key, { ts: p.createdAt.getTime(), count: 1 }); }
      }
      let pgIdx = 0;
      for (const [, g] of Array.from(photoGroups)) {
        timeline.push({
          id: `ph-${pgIdx++}`,
          ts: g.ts,
          type: "photo",
          text: g.count === 1 ? "1 photo uploaded" : `${g.count} photos uploaded`,
        });
      }

      // Synthetic "completed" event — if the job is marked complete but no history
      // row exists for it (e.g. completed via markComplete which doesn't write history),
      // append one using completedAt (precise) or updatedAt (fallback).
      const alreadyHasCompleted = timeline.some(e => e.type === "complete");
      if (!alreadyHasCompleted && (job.jobStatus === "completed" || job.bookingStatus === "completed")) {
        const completedTs = job.completedAt
          ? job.completedAt.getTime()
          : job.updatedAt.getTime();
        const cleanerFirstNameFinal = job.cleanerName?.split(" ")[0] ?? "Team";
        timeline.push({
          id: "synthetic-complete",
          ts: completedTs,
          type: "complete",
          text: `${cleanerFirstNameFinal} marked job complete`,
        });
      }

      timeline.sort((a, b) => a.ts - b.ts);

      // Merge thread messages
      type ThreadMessage = {
        id: string;
        ts: number;
        from: string;
        role: string;
        body: string;
        mediaUrl?: string | null;
        quickAction?: string | null;
        metadata?: string | null;
        replyToId?: number | null;
        replyToBody?: string | null;
        replyToAuthor?: string | null;
        source: "ops" | "sms";
        deliveryStatus?: string | null;
        isEtaUpdate?: boolean;
      };

      const thread: ThreadMessage[] = [];

      for (const m of opsMessages) {
        thread.push({
          id: `ops-${m.id}`,
          ts: m.createdAt.getTime(),
          from: m.authorName,
          role: m.authorRole,
          body: m.body,
          mediaUrl: m.mediaUrl,
          quickAction: m.quickAction,
          metadata: m.metadata ?? null,
          replyToId: m.replyToId ?? null,
          replyToBody: m.replyToBody ?? null,
          replyToAuthor: m.replyToAuthor ?? null,
          source: "ops",
        });
      }

      for (const s of smsReplies) {
        // Skip system_outbound rows — these are the same client-facing automation SMS
        // already tracked in fieldMgmtLog (client_pre_job, client_on_the_way, etc.).
        // Including both causes duplicate cards in the job thread.
        if (s.senderType === "system_outbound") continue;
        thread.push({
          id: `sms-${s.id}`,
          ts: s.receivedAt.getTime(),
          from: s.senderType === "cleaner" ? (profile?.name ?? "Cleaner") : s.senderType === "system" ? "System (Manual SMS)" : (job.customerName ?? "Client"),
          role: s.senderType,
          body: s.body,
          source: "sms",
          deliveryStatus: (s as any).deliveryStatus ?? null,
        });
      }

      // Add outbound SMS sent to client from the automation engine (fieldMgmtLog)
      const CLIENT_FACING_STEPS = new Set(["client_pre_job", "client_on_the_way", "client_running_late", "client_eta_approaching"]);
      const STEP_LABELS: Record<string, string> = {
        client_pre_job: "Pre-Job Reminder",
        client_on_the_way: "On the Way",
        client_running_late: "Running Late",
        client_eta_approaching: "ETA Approaching",
      };
      for (const f of fmLog) {
        // Include eta_update_* steps (ETA update SMS sent to client on each ETA change)
        const isEtaUpdate = f.step.startsWith("eta_update_");
        // client_running_late is logged with a timestamp suffix (e.g. client_running_late_1234567890)
        // to allow multiple running-late SMSes per job — match the prefix too.
        const isRunningLate = f.step === "client_running_late" || f.step.startsWith("client_running_late_");
        if (!f.smsSent || (!CLIENT_FACING_STEPS.has(f.step) && !isEtaUpdate && !isRunningLate)) continue;
        // Normalise the step label for timestamped variants
        const displayStep = isRunningLate ? "client_running_late" : f.step;
        thread.push({
          id: `fmlog-${f.id}`,
          ts: f.firedAt.getTime(),
          from: isEtaUpdate ? "System (ETA Update)" : `System (${STEP_LABELS[displayStep] ?? displayStep})`,
          role: "system_outbound",
          body: f.smsSent,
          source: "sms",
          deliveryStatus: (f as any).deliveryStatus ?? null,
          isEtaUpdate,
        });
      }

      // Add manual outbound SMS (senderType="system") from jobSmsReplies
      // (these are logged by sendJobSms in fieldMgmtRouter)
      // They are already included in smsReplies above since we fetch all rows,
      // so no extra loop needed — the role "system" will be handled by the frontend.

      thread.sort((a, b) => a.ts - b.ts);

      return {
        job: {
          id: job.id,
          title: job.customerName ?? job.jobAddress ?? "Job",
          client: job.customerName ?? "",
          address: job.jobAddress ?? "",
          serviceType: job.serviceType ?? "",
          price: job.jobRevenue ? `$${job.jobRevenue}` : "",
          time: formatTime(job.serviceDateTime),
          serviceDateTime: job.serviceDateTime,
          status: toPriorityStatus(job.jobStatus, job.flagged),
          jobStatus: job.jobStatus,
          issueNote: job.issueNote ?? null,
          customerNotes: job.customerNotes ?? null,
          staffNotes: job.staffNotes ?? null,
          adminNotes: job.adminNotes ?? null,
          flagged: job.flagged === 1,
          openFlagId: openFlag?.id ?? null,
          openFlagNote: openFlag?.note ?? null,
          openFlaggedBy: openFlag?.flaggedByName ?? null,
          photoSubmitted: job.photoSubmitted === 1,
          customerPhone: job.customerPhone ?? null,
          cleanerPhone: profile?.phone ?? null,
          cleanerName: job.cleanerName,
          teamName: job.teamName ?? null,
          // Sign-off data
          signatureUrl: job.signatureUrl ?? null,
          customerResponse: job.customerResponse ?? null,
          customerSignoffNotes: (job as any).customerNotes ?? null,
          customerNotHome: (job as any).customerNotHome === 1,
        },
        photos: photos.map(p => ({
          id: p.id,
          url: p.photoUrl,
          thumbnailUrl: p.thumbnailUrl ?? p.photoUrl,
          photoType: (p as any).photoType ?? "general",
          createdAt: p.createdAt,
        })),
        timeline,
        thread,
      };
    }),

  /**
   * Post an internal ops message to a job thread or channel.
   */
  sendMessage: opsChatProcedure
    .input(
      z.object({
        cleanerJobId: z.number().int().positive().optional(),
        channel: z.string().max(64).optional(),
        body: z.string().min(1).max(4000),
        authorName: z.string().min(1).max(128),
        authorRole: z.enum(["office", "agent", "system"]).default("office"),
        mediaUrl: z.string().optional(), // JSON array of URLs or single URL for backwards compat
        quickAction: z.string().max(64).optional(),
        /** Quote-reply: ID of the message being replied to */
        replyToId: z.number().int().positive().optional(),
        /** Quote-reply: snapshot of replied-to body (truncated to 512 chars) */
        replyToBody: z.string().max(512).optional(),
        /** Quote-reply: display name of replied-to author */
        replyToAuthor: z.string().max(128).optional(),
        /** Slack-style thread: ID of the parent message this is a reply to */
        threadParentId: z.number().int().positive().optional(),
        /** Arbitrary JSON metadata for card rendering */
        metadata: z.string().max(4000).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");

      // Dedup guard: if this is an "I'm Back" message, check whether the same author
      // already posted one in the last 10 seconds. If so, silently skip the insert.
      // This prevents duplicate messages when the button click + keystroke handler
      // both fire before React has propagated the awayStatus state update.
      if (input.quickAction === "away_status:back") {
        const tenSecondsAgo = new Date(Date.now() - 10_000);
        const recent = await db
          .select({ id: opsChatMessages.id })
          .from(opsChatMessages)
          .where(
            and(
              eq(opsChatMessages.authorName, input.authorName),
              eq(opsChatMessages.quickAction, "away_status:back"),
              gte(opsChatMessages.createdAt, tenSecondsAgo)
            )
          )
          .limit(1);
        if (recent.length > 0) {
          return { success: true, deduped: true };
        }
      }

      const [insertResult] = await db.insert(opsChatMessages).values({
        cleanerJobId: input.cleanerJobId ?? null,
        channel: input.channel ?? null,
        authorName: input.authorName,
        authorRole: input.authorRole,
        body: input.body,
        mediaUrl: input.mediaUrl ?? null,
        quickAction: input.quickAction ?? null,
        metadata: input.metadata ?? null,
        replyToId: input.replyToId ?? null,
        replyToBody: input.replyToBody ?? null,
        replyToAuthor: input.replyToAuthor ?? null,
        threadParentId: input.threadParentId ?? null,
      });
      const newMessageId = (insertResult as any).insertId as number;

      // ── Super-alert detection (double-tag) ────────────────────────────────────
      // Only runs when the body contains at least two @ symbols — skips the DB
      // hit entirely for normal messages, keeping send latency identical to before.
      let superAlertTargets: string[] = [];
      if ((input.body.match(/@/g)?.length ?? 0) >= 2) {
        const bodyLower = input.body.toLowerCase();
        const countTag = (name: string) => {
          const tag = "@" + name.toLowerCase();
          let count = 0, pos = 0;
          while ((pos = bodyLower.indexOf(tag, pos)) !== -1) { count++; pos += tag.length; }
          return count;
        };

        const allAgents = await getAllAgents();

        if (countTag("everyone") >= 2) {
          superAlertTargets = allAgents.filter(a => a.isActive).map(a => a.name);
        } else {
          for (const agent of allAgents) {
            if (countTag(agent.name) >= 2) superAlertTargets.push(agent.name);
          }
        }

        if (superAlertTargets.length > 0) {
          await db.insert(chatSuperAlerts).values(
            superAlertTargets.map(name => ({
              messageId: newMessageId,
              channel: input.channel ?? "command",
              targetAgentName: name,
              senderName: input.authorName,
              messageBody: input.body,
              repliedAt: null,
            }))
          );
          broadcastOpsUpdate("super_alert", { targetAgentNames: superAlertTargets });
        }
      }
      // ── End super-alert ───────────────────────────────────────────────────────

      // Fire Web Push to all agents for real messages (skip system/away status noise)
      const isSystemNoise = input.quickAction?.startsWith("away_status") || input.authorRole === "system";
      if (!isSystemNoise) {
        const context = input.cleanerJobId
          ? `Job #${input.cleanerJobId}`
          : input.channel
          ? `#${input.channel}`
          : "Command Chat";
        const bodyPreview = input.body.length > 120 ? input.body.slice(0, 117) + "..." : input.body;
        void sendPushToAll({
          title: `${input.authorName} · ${context}`,
          body: bodyPreview,
          tag: `ops-msg-${input.cleanerJobId ?? input.channel ?? "cmd"}`,
          url: "/ops-chat",
          playSound: true,
        });
      }

      // Broadcast to all connected SSE clients so they refetch immediately
      broadcastOpsUpdate("new_message", {
        channel: input.channel,
        jobId: input.cleanerJobId,
        threadParentId: input.threadParentId,
      });

      // Maya in Command Chat (owner-approved 2026-12-19), and each board's AI teammates on their own board (owner,
      // 2026-12-19: "give each agent maya's skills as a baseline and us the ability to @ the agents that are showing on
      // that board"): a tag, a quote-reply or a thread reply may be for one of them. They answer in the background (sending
      // never waits for them); ./maya/chat decides who, if anyone, answers.
      const aiChat = input.channel === "command" || (boardRooms.BOARD_ROOM_KEYS as readonly string[]).includes(input.channel ?? "");
      if (aiChat && !input.cleanerJobId && input.authorRole !== "system"
        && (input.body.includes("@") || input.replyToId || input.threadParentId)) {
        void import("./maya/live").then((maya) => maya.answerCommandMessage(newMessageId))
          .catch((error) => console.error("[Maya] could not start:", error instanceof Error ? error.message : error));
      }

      return { success: true, messageId: newMessageId, superAlertTargets: superAlertTargets ?? [] };
    }),

  /**
   * Thread teammates (owner-approved 2026-12-23): "Add teammate" / "Remove" in a board thread (and Maya in Command Chat).
   * Posts "Grant joined the thread" / "Grant left the thread" in the thread (metadata.threadTeammate; no table). After a
   * join, the teammate reads the thread and answers its latest message in the background.
   */
  threadTeammate: opsChatProcedure
    .input(z.object({
      parentId: z.number().int().positive(),
      name: z.string().min(1).max(64),
      action: z.enum(["joined", "left"]),
      authorName: z.string().min(1).max(128),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const [parent] = await db.select({ id: opsChatMessages.id, channel: opsChatMessages.channel, threadParentId: opsChatMessages.threadParentId,
        cleanerJobId: opsChatMessages.cleanerJobId, dmThread: opsChatMessages.dmThread })
        .from(opsChatMessages).where(eq(opsChatMessages.id, input.parentId)).limit(1);
      if (!parent || parent.threadParentId || parent.cleanerJobId != null || parent.dmThread) throw new TRPCError({ code: "BAD_REQUEST", message: "That thread was not found." });
      const channel = parent.channel ?? "";
      // Command Chat cards (owner, 2026-12-28): Maya, and any board teammate (Grant, Kai, Sofia, …) can be added too.
      // Every board's thread too (owner, 2026-12-28: "if i mention grant nothing happens"): its own teammates first, then any
      // other board's (Maya stays Command Chat's).
      const everyBoardMate = Object.values(BOARD_TEAM_ROSTER).flatMap((board) => board.team.map((member) => member.name));
      const team = channel === "command"
        ? Array.from(new Set(["Maya", ...everyBoardMate]))
        : BOARD_TEAM_ROSTER[channel] ? Array.from(new Set([...(BOARD_TEAM_ROSTER[channel]?.team ?? []).map((member) => member.name), ...everyBoardMate])) : [];
      const name = team.find((member) => member.toLowerCase() === input.name.trim().toLowerCase());
      if (!name) throw new TRPCError({ code: "BAD_REQUEST", message: `${input.name} is not on this board.` });
      const [insertResult] = await db.insert(opsChatMessages).values({
        channel, authorName: name, authorRole: "system",
        body: threadTeammateLine(name, input.action),
        metadata: JSON.stringify({ [THREAD_TEAMMATE_KEY]: { name, action: input.action, by: input.authorName } }),
        threadParentId: parent.id,
      });
      const lineId = (insertResult as any).insertId as number;
      broadcastOpsUpdate("new_message", { channel, threadParentId: parent.id });
      if (input.action === "joined") {
        void import("./maya/live").then((maya) => maya.answerThreadJoinLive(lineId))
          .catch((error) => console.error("[Maya] thread join could not start:", error instanceof Error ? error.message : error));
      }
      return { success: true, messageId: lineId };
    }),

  /**
   * Fetch messages for a named channel (urgent, dispatch, general, cleaners).
   */
  listChannelMessages: opsChatProcedure
    .input(z.object({ channel: z.string().min(1).max(64) }))
    // One shared copy per channel for every open board (owner, 2026-12-28: database cost); see ./commandChatInboxShared.
    .query(({ input }) => sharedChannelFeed(input.channel)),

  /**
   * Live board updates (owner-approved 2027-01-02, ./boardFeedVersions): the same feed as listChannelMessages, but only what
   * changed since the version the board already has (or the whole feed when the server doesn't know that version).
   */
  channelFeedChanges: opsChatProcedure
    .input(z.object({ channel: z.string().min(1).max(64), since: z.string().max(64).nullable() }))
    .query(async ({ input }) => feedChangesSince(input.channel, await sharedChannelFeed(input.channel), input.since)),

  /** Live board updates switch (owner-approved 2027-01-02): on unless an admin turned it off in Settings. Every staff board reads it. */
  liveBoardUpdates: opsChatProcedure.query(async () => ({ enabled: await liveBoardUpdatesOn() })),

  /**
   * Fetch all thread replies for a given parent message ID.
   */
  getThreadReplies: opsChatProcedure
    .input(z.object({ parentId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return { parent: null, replies: [] };

      // Fetch parent message
      const [parent] = await db
        .select()
        .from(opsChatMessages)
        .where(eq(opsChatMessages.id, input.parentId))
        .limit(1);

      if (!parent) return { parent: null, replies: [] };
      // Command Chat (owner-approved 2026-12-12): a private message is never shown here to anyone outside it.
      if (parent.dmThread) {
        const { identity } = await slackChatContext(ctx);
        if (!slackChat.isDmParticipant(parent.dmThread, identity)) return { parent: null, replies: [] };
      }

      // Fetch all replies
      const replies = await db
        .select()
        .from(opsChatMessages)
        .where(eq(opsChatMessages.threadParentId, input.parentId))
        .orderBy(opsChatMessages.createdAt);

      const mapMsg = (m: typeof parent) => ({
        id: m.id,
        ts: m.createdAt.getTime(),
        from: m.authorName,
        role: m.authorRole,
        body: m.body,
        mediaUrl: m.mediaUrl ?? null,
        quickAction: m.quickAction ?? null,
        threadParentId: m.threadParentId ?? null,
        // Command Chat (owner-approved 2026-12-12): lets the thread show "(edited)" / deleted; private copy removed.
        metadata: slackChat.publicChatMetadata(m.metadata),
      });

      return {
        parent: mapMsg(parent),
        replies: replies.map(mapMsg),
      };
    }),

  /**
   * List all threads in the command channel that have at least one reply.
   * Returns parent message + reply count + last reply preview, sorted by most recent activity.
   */
    listActiveThreads: opsChatProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    // Get all reply messages in the command channel, and the messages they answer. One shared copy for every open
    // board (owner, 2026-12-28: database cost; see ./commandChatInboxShared); the read marks below stay per person.
    const { replies, parents } = await sharedRead("board", "opsChat.listActiveThreads", async () => {
    const replies = await db
      .select({
        threadParentId: opsChatMessages.threadParentId,
        id: opsChatMessages.id,
        body: opsChatMessages.body,
        authorName: opsChatMessages.authorName,
        createdAt: opsChatMessages.createdAt,
      })
      // Database cost (owner, 2026-12-28): TiDB reads the whole channel for this unless told to use the thread index
      // (migration 0107, already on production). Same rows, same order.
      .from(opsChatMessages, { useIndex: ["ix_ocm_thread_parent_created"] })
      .where(
        and(
          eq(opsChatMessages.channel, "command"),
          isNotNull(opsChatMessages.threadParentId)
        )
      )
      .orderBy(opsChatMessages.createdAt);
    if (replies.length === 0) return { replies, parents: [] as Array<typeof opsChatMessages.$inferSelect> };
    const parents = await db
      .select()
      .from(opsChatMessages)
      .where(inArray(opsChatMessages.id, Array.from(new Set(replies.map(r => r.threadParentId!)))));
    return { replies, parents };
    });

    if (replies.length === 0) return [];

    // Group by parent
    const byParent: Record<number, typeof replies> = {};
    for (const r of replies) {
      const pid = r.threadParentId!;
      if (!byParent[pid]) byParent[pid] = [];
      byParent[pid].push(r);
    }

    const parentIds = Object.keys(byParent).map(Number);

    // Fetch this caller's read records for thread channels (keyed as "thread:{parentId}")
    const callerId = ctx.opsCaller.id;
    const threadChannelKeys = parentIds.map(id => `thread:${id}`);
    const readRows = threadChannelKeys.length > 0
      ? await db.select({ channel: opsChatReads.channel, lastReadMessageId: opsChatReads.lastReadMessageId })
          .from(opsChatReads)
          .where(and(
            eq(opsChatReads.callerId, callerId),
            inArray(opsChatReads.channel, threadChannelKeys),
          ))
      : [];
    const readByChannel = new Map(readRows.map(r => [r.channel!, r.lastReadMessageId]));

    // Build result sorted by most recent reply
    const threads = parents.map((p) => {
      const threadReplies = byParent[p.id] ?? [];
      const lastReply = threadReplies[threadReplies.length - 1];
      const lastReplyMsgId = lastReply?.id ?? 0;
      const lastReadMsgId = readByChannel.get(`thread:${p.id}`) ?? 0;
      const hasUnread = lastReplyMsgId > lastReadMsgId;
      return {
        parentId: p.id,
        parentBody: p.body,
        parentFrom: p.authorName,
        parentTs: p.createdAt.getTime(),
        replyCount: threadReplies.length,
        lastReplyFrom: lastReply?.authorName ?? null,
        lastReplyBody: lastReply?.body ?? null,
        lastReplyTs: lastReply?.createdAt.getTime() ?? p.createdAt.getTime(),
        lastReplyMsgId,
        hasUnread,
      };
    });

    // Sort by most recent activity
    threads.sort((a, b) => b.lastReplyTs - a.lastReplyTs);
    return threads;
  }),

  /**
   * Mark every active Command Chat thread as read for the current caller.
   * This only writes the caller's own per-thread read markers; it never
   * changes messages, thread contents, or any other user's read state.
   */
  markAllActiveThreadsRead: opsChatProcedure.mutation(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { markedThreadCount: 0 };

    const replies = await db
      .select({ threadParentId: opsChatMessages.threadParentId, id: opsChatMessages.id })
      .from(opsChatMessages)
      .where(and(
        eq(opsChatMessages.channel, "command"),
        isNotNull(opsChatMessages.threadParentId),
      ));

    const latestReplyByParent = new Map<number, number>();
    for (const reply of replies) {
      if (!reply.threadParentId) continue;
      const latestId = latestReplyByParent.get(reply.threadParentId) ?? 0;
      if (reply.id > latestId) latestReplyByParent.set(reply.threadParentId, reply.id);
    }
    if (latestReplyByParent.size === 0) return { markedThreadCount: 0 };

    const callerId = ctx.opsCaller.id;
    const callerName = ctx.opsCaller.name;
    const threadChannels = Array.from(latestReplyByParent.keys(), (parentId) => `thread:${parentId}`);
    const existingReads = await db
      .select({ channel: opsChatReads.channel, lastReadMessageId: opsChatReads.lastReadMessageId })
      .from(opsChatReads)
      .where(and(
        eq(opsChatReads.callerId, callerId),
        isNull(opsChatReads.cleanerJobId),
        inArray(opsChatReads.channel, threadChannels),
      ));
    const existingReadByChannel = new Map<string, number>();
    for (const read of existingReads) {
      if (read.channel) {
        existingReadByChannel.set(read.channel, Math.max(existingReadByChannel.get(read.channel) ?? 0, read.lastReadMessageId));
      }
    }

    await db.transaction(async (tx) => {
      for (const [parentId, lastReplyMessageId] of Array.from(latestReplyByParent.entries())) {
        const channel = `thread:${parentId}`;
        const lastReadMessageId = Math.max(existingReadByChannel.get(channel) ?? 0, lastReplyMessageId);
        if (existingReadByChannel.has(channel)) {
          await tx.update(opsChatReads)
            .set({ lastReadMessageId, callerName, updatedAt: new Date() })
            .where(and(
              eq(opsChatReads.callerId, callerId),
              eq(opsChatReads.channel, channel),
              isNull(opsChatReads.cleanerJobId),
            ));
        } else {
          await tx.insert(opsChatReads).values({
            callerId,
            callerName,
            channel,
            cleanerJobId: null,
            lastReadMessageId,
          });
        }
      }
    });

    return { markedThreadCount: latestReplyByParent.size };
  }),

  /**
   * Threads page (owner-approved 2026-12-24): every thread on Command Chat and the boards, with this person's unread,
   * follow and read state. Read-only. See server/threadsInbox.ts.
   */
  threadsInbox: opsChatProcedure
    .input(z.object({ days: z.number().int().min(1).max(THREADS_MAX_WINDOW_DAYS).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const { db, identity } = await slackChatContext(ctx);
      return loadThreadsInbox(db, { readerId: ctx.opsCaller.id, names: [...identity.names, ctx.opsCaller.name] }, { days: input?.days });
    }),

  /** The sidebar's Threads number: followed threads with new replies, and their newest replies for the follow card. Read-only. */
  threadsUnreadCount: opsChatProcedure.query(async ({ ctx }) => {
    const { db, identity } = await slackChatContext(ctx);
    const viewer = { readerId: ctx.opsCaller.id, names: [...identity.names, ctx.opsCaller.name] };
    const { threads, counts } = await loadThreadsInbox(db, viewer);
    return { count: counts.unread, replies: followedReplies(threads, viewer) };
  }),

  /** Follow / unfollow a thread for this person only. */
  setThreadFollow: opsChatProcedure
    .input(z.object({ parentId: z.number().int().positive(), following: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      if ((await latestReplyId(db, input.parentId)) === null) throw new TRPCError({ code: "NOT_FOUND", message: "That thread was not found." });
      await saveThreadMark(db, { readerId: ctx.opsCaller.id, name: ctx.opsCaller.name }, followKey(input.parentId), input.following ? 1 : 0);
      return { ok: true as const };
    }),

  /** This person's own Follow choice for one thread (1 / 0), or null when they never pressed Follow. Read-only. */
  threadFollowState: opsChatProcedure
    .input(z.object({ parentId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return { mark: null };
      const rows: Array<{ value: number }> = await db.select({ value: opsChatReads.lastReadMessageId }).from(opsChatReads)
        .where(and(eq(opsChatReads.callerId, ctx.opsCaller.id), eq(opsChatReads.channel, followKey(input.parentId)), isNull(opsChatReads.cleanerJobId)));
      return { mark: rows.length ? (rows.some((row) => row.value === 1) ? 1 : 0) : null };
    }),

  /** Mark a thread read or unread, for this person only (like Slack; owner, 2026-12-24). Moves their own thread:<id> mark. */
  setThreadRead: opsChatProcedure
    .input(z.object({ parentId: z.number().int().positive(), read: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { db, identity } = await slackChatContext(ctx);
      const mark = await threadReadMark(db, input.parentId, { names: [...identity.names, ctx.opsCaller.name] }, input.read);
      if (mark === null) throw new TRPCError({ code: "NOT_FOUND", message: "That thread was not found." });
      await saveThreadMark(db, { readerId: ctx.opsCaller.id, name: ctx.opsCaller.name }, readKey(input.parentId), mark);
      return { ok: true as const };
    }),

  /** "Mark all as read" on the Threads page (owner-approved 2026-12-27): this person's own read marks only. */
  markAllThreadsRead: opsChatProcedure
    .input(z.object({ days: z.number().int().min(1).max(THREADS_MAX_WINDOW_DAYS).optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      const { db, identity } = await slackChatContext(ctx);
      const viewer = { readerId: ctx.opsCaller.id, names: [...identity.names, ctx.opsCaller.name] };
      const { threads } = await loadThreadsInbox(db, viewer, { days: input?.days });
      const marks = allReadMarks(threads);
      for (const { parentId, mark } of marks) await saveThreadMark(db, { readerId: ctx.opsCaller.id, name: ctx.opsCaller.name }, readKey(parentId), mark);
      return { marked: marks.length };
    }),

  /**
   * Channel message counts for the sidebar badges.
   */
  getChannelCounts: opsChatProcedure.query(async () => {
    const db = await getDb();
    if (!db) return { urgent: 0, dispatch: 0, general: 0, cleaners: 0 };

    const channels = ["urgent", "dispatch", "general", "cleaners"] as const;

    // Single indexed GROUP BY query instead of 4 separate full-table scans
    const rows = await db
      .select({
        channel: opsChatMessages.channel,
        cnt: sql<number>`COUNT(*)`,
      })
      .from(opsChatMessages)
      .where(inArray(opsChatMessages.channel, channels as unknown as string[]))
      .groupBy(opsChatMessages.channel);

    const result: Record<string, number> = { urgent: 0, dispatch: 0, general: 0, cleaners: 0 };
    for (const row of rows) {
      if (row.channel) result[row.channel] = Number(row.cnt);
    }

    return result as { urgent: number; dispatch: number; general: number; cleaners: number };
  }),

  /**
   * Flag an issue on a job. Requires an issueNote and at least one photo URL.
   * Creates a row in issue_flags and updates cleanerJobs.flagged + issueNote.
   */
  flagIssue: opsChatProcedure
    .input(
      z.object({
        cleanerJobId: z.number().int().positive(),
        issueNote: z.string().min(1).max(2000),
        photoUrl: z.string().url().optional(), // required in practice — validated in UI
        flaggedByName: z.string().min(1).max(128),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");

      const now = Date.now();

      await db.insert(issueFlags).values({
        cleanerJobId: input.cleanerJobId,
        issueNote: input.issueNote,
        flaggedAt: now,
        flaggedBy: ctx.opsCaller.id,
        flaggedByName: input.flaggedByName,
        hasPhoto: input.photoUrl ? 1 : 0,
      });

      // Also update the job row so the priority queue reflects it immediately
      await db
        .update(cleanerJobs)
        .set({ flagged: 1, issueNote: input.issueNote })
        .where(eq(cleanerJobs.id, input.cleanerJobId));

      // Post a system message into the job thread for visibility
      await db.insert(opsChatMessages).values({
        cleanerJobId: input.cleanerJobId,
        channel: null,
        authorName: input.flaggedByName,
        authorRole: "office",
        body: `⚠️ Issue flagged: ${input.issueNote}`,
        mediaUrl: input.photoUrl ?? null,
        quickAction: "issue",
      });

      // Auto-post a system alert into the MIB Command Chat (command channel)
      // so the whole team sees it in real time without opening the job thread
      const [jobRow] = await db
        .select({ customerName: cleanerJobs.customerName, jobAddress: cleanerJobs.jobAddress })
        .from(cleanerJobs)
        .where(eq(cleanerJobs.id, input.cleanerJobId))
        .limit(1);
      const jobLabel = jobRow?.customerName
        ? `${jobRow.customerName.split(" ")[0]} Home`
        : jobRow?.jobAddress ?? `Job #${input.cleanerJobId}`;
      await db.insert(opsChatMessages).values({
        cleanerJobId: null,
        channel: "command",
        authorName: "🚨 Dispatch Alert",
        authorRole: "office",
        body: `🚨 Issue raised at **${jobLabel}** (Job #${input.cleanerJobId}): ${input.issueNote}`,
        mediaUrl: input.photoUrl ?? null,
        quickAction: "issue",
      });

      // Broadcast job + command channel update
      broadcastOpsUpdate("job_update", { jobId: input.cleanerJobId });

      return { success: true };
    }),

  /**
   * Resolve an open issue flag. Records who resolved it, when, and the resolution note.
   */
  resolveIssue: opsChatProcedure
    .input(
      z.object({
        flagId: z.number().int().positive(),
        resolutionNote: z.string().min(1).max(2000),
        resolvedByName: z.string().min(1).max(128),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");

      const now = Date.now();

      // Get the flag to find the job
      const [flag] = await db
        .select()
        .from(issueFlags)
        .where(eq(issueFlags.id, input.flagId))
        .limit(1);

      if (!flag) throw new Error("Flag not found");
      if (flag.resolvedAt) throw new Error("Flag already resolved");

      await db
        .update(issueFlags)
        .set({
          resolvedAt: now,
          resolvedBy: ctx.opsCaller.id,
          resolvedByName: input.resolvedByName,
          resolutionNote: input.resolutionNote,
        })
        .where(eq(issueFlags.id, input.flagId));

      // Check if any other open flags remain for this job
      const remaining = await db
        .select({ id: issueFlags.id })
        .from(issueFlags)
        .where(and(eq(issueFlags.cleanerJobId, flag.cleanerJobId), isNull(issueFlags.resolvedAt)));

      if (remaining.length === 0) {
        // No more open flags — clear the job's flagged state
        await db
          .update(cleanerJobs)
          .set({ flagged: 0 })
          .where(eq(cleanerJobs.id, flag.cleanerJobId));
      }

      // Post styled issue_resolved card into the job thread
      const resolvedJobMeta = JSON.stringify({
        issueTitle: flag.issueNote,   // original issue description shown as "Original Issue"
        issueNote: flag.issueNote,    // also populate issueNote for backward compat
        resolutionNote: input.resolutionNote,
        resolvedBy: input.resolvedByName,
        resolvedAt: Date.now(),
      });
      await db.insert(opsChatMessages).values({
        cleanerJobId: flag.cleanerJobId,
        channel: null,
        authorName: input.resolvedByName,
        authorRole: "office",
        body: `✅ Issue resolved by ${input.resolvedByName}: ${input.resolutionNote}`,
        mediaUrl: null,
        quickAction: "issue_resolved",
        metadata: resolvedJobMeta,
      });

      // Auto-post a styled issue_resolved card into the MIB Command Chat
      const [jobRow] = await db
        .select({ customerName: cleanerJobs.customerName, jobAddress: cleanerJobs.jobAddress })
        .from(cleanerJobs)
        .where(eq(cleanerJobs.id, flag.cleanerJobId))
        .limit(1);
      const jobLabel = jobRow?.customerName
        ? `${jobRow.customerName.split(" ")[0]} Home`
        : jobRow?.jobAddress ?? `Job #${flag.cleanerJobId}`;
      const resolvedCmdMeta = JSON.stringify({
        issueTitle: flag.issueNote,
        issueNote: null,
        jobTitle: jobLabel,
        resolutionNote: input.resolutionNote,
        resolvedBy: input.resolvedByName,
        resolvedAt: Date.now(),
      });
      await db.insert(opsChatMessages).values({
        cleanerJobId: null,
        channel: "command",
        authorName: input.resolvedByName,
        authorRole: "office",
        body: `✅ Issue resolved at ${jobLabel} (Job #${flag.cleanerJobId}) by ${input.resolvedByName}: ${input.resolutionNote}`,
        mediaUrl: null,
        quickAction: "issue_resolved",
        metadata: resolvedCmdMeta,
      });

      // Broadcast job update so all agents see the resolution immediately
      broadcastOpsUpdate("job_update", { jobId: flag.cleanerJobId });

      return { success: true };
    }),

  /**
   * Get all open issue flags for today's jobs (for the escalation countdown).
   */
  getOpenFlags: opsChatProcedure.query(async () => {
    const db = await getDb();
    if (!db) return [];

    const today = todayDateString();

    // Get today's job IDs
    const todayJobs = await db
      .select({ id: cleanerJobs.id })
      .from(cleanerJobs)
      .where(and(eq(cleanerJobs.jobDate, today), ne(cleanerJobs.bookingStatus, "rescheduled"), ne(cleanerJobs.bookingStatus, "cancelled")));

    if (todayJobs.length === 0) return [];

    const jobIds = todayJobs.map((j) => j.id);

    const flags = await db
      .select()
      .from(issueFlags)
      .where(
        and(
          isNull(issueFlags.resolvedAt),
          or(...jobIds.map((id) => eq(issueFlags.cleanerJobId, id)))
        )
      )
      .orderBy(issueFlags.flaggedAt);

    return flags.map((f) => ({
      id: f.id,
      cleanerJobId: f.cleanerJobId,
      issueNote: f.issueNote,
      flaggedAt: f.flaggedAt,
      flaggedByName: f.flaggedByName ?? "",
      hasPhoto: f.hasPhoto === 1,
    }));
  }),

  /**
   * Mark all messages up to `lastMessageId` as read for the current caller.
   * Called when the user opens a channel or job thread.
   */
  markRead: opsChatProcedure
    .input(z.object({
      lastMessageId: z.number().int().positive(),
      channel: z.string().optional(),
      cleanerJobId: z.number().int().positive().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return;
      const callerId = ctx.opsCaller.id;
      const callerName = ctx.opsCaller.name;
      // Upsert: update if exists, insert if not
      const existing = await db
        .select({ id: opsChatReads.id })
        .from(opsChatReads)
        .where(
          and(
            eq(opsChatReads.callerId, callerId),
            input.channel ? eq(opsChatReads.channel, input.channel) : isNull(opsChatReads.channel),
            input.cleanerJobId ? eq(opsChatReads.cleanerJobId, input.cleanerJobId) : isNull(opsChatReads.cleanerJobId),
          )
        )
        .limit(1);
      if (existing.length > 0) {
        await db.update(opsChatReads)
          .set({ lastReadMessageId: input.lastMessageId, callerName, updatedAt: new Date() })
          .where(eq(opsChatReads.id, existing[0].id));
      } else {
        await db.insert(opsChatReads).values({
          callerId,
          callerName,
          channel: input.channel ?? null,
          cleanerJobId: input.cleanerJobId ?? null,
          lastReadMessageId: input.lastMessageId,
        });
      }
    }),

  /**
   * Get who has seen a specific message (for read receipts).
   * Returns names of callers whose lastReadMessageId >= the given messageId.
   */
  getSeenBy: opsChatProcedure
    .input(z.object({
      messageId: z.number().int().positive(),
      channel: z.string().optional(),
      cleanerJobId: z.number().int().positive().optional(),
    }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return { seenBy: [] };
      const { gte: gteOp } = await import("drizzle-orm");
      const rows = await db
        .select({ callerName: opsChatReads.callerName, callerId: opsChatReads.callerId })
        .from(opsChatReads)
        .where(
          and(
            gteOp(opsChatReads.lastReadMessageId, input.messageId),
            input.channel ? eq(opsChatReads.channel, input.channel) : isNull(opsChatReads.channel),
            input.cleanerJobId ? eq(opsChatReads.cleanerJobId, input.cleanerJobId) : isNull(opsChatReads.cleanerJobId),
          )
        );
      // Exclude the current caller from their own read receipts
      const seenBy = rows
        .filter((r) => r.callerId !== ctx.opsCaller.id)
        .map((r) => r.callerName);
      return { seenBy };
    }),

  /**
   * getSeenByBulk — batch version of getSeenBy.
   * Returns a FLAT array of { messageId, callerName } pairs to avoid superjson
   * depth-limit issues with Record<number, string[]>. Client groups by messageId.
   * A caller has "seen" message N if their lastReadMessageId >= N.
   */
  getSeenByBulk: opsChatProcedure
    .input(z.object({
      messageIds: z.array(z.number().int().positive()).max(1000),
      channel: z.string().optional(),
      cleanerJobId: z.number().int().positive().optional(),
    }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db || input.messageIds.length === 0) return { reads: [] as { messageId: number; callerName: string }[] };
      try {
        // Fetch all read rows for this channel/thread in one query
        const rows = await db
          .select({
            callerName: opsChatReads.callerName,
            callerId: opsChatReads.callerId,
            lastReadMessageId: opsChatReads.lastReadMessageId,
          })
          .from(opsChatReads)
          .where(
            and(
              input.channel ? eq(opsChatReads.channel, input.channel) : isNull(opsChatReads.channel),
              input.cleanerJobId ? eq(opsChatReads.cleanerJobId, input.cleanerJobId) : isNull(opsChatReads.cleanerJobId),
            )
          );
        // Return flat list: (msgId, readerName) for every reader whose lastRead >= msgId
        // Excludes self. Client builds the map.
        const myCallerId = ctx.opsCaller.id;
        const reads: { messageId: number; callerName: string }[] = [];
        for (const msgId of input.messageIds) {
          for (const r of rows) {
            if (r.callerId !== myCallerId && r.lastReadMessageId >= msgId) {
              reads.push({ messageId: msgId, callerName: r.callerName });
            }
          }
        }
        return { reads };
      } catch (e) {
        // DB hiccup — return empty rather than crashing the server
        console.error('[getSeenByBulk] DB error, returning empty:', e);
        return { reads: [] as { messageId: number; callerName: string }[] };
      }
    }),

  /**
   * uploadOpsPhoto — upload an image from the admin/agent OpsChat composer.
   * Accepts base64-encoded image, stores in S3, returns the public URL.
   * The caller then includes the URL in a sendMessage call as mediaUrl.
   */
  uploadOpsPhoto: opsChatProcedure
    .input(z.object({
      filename: z.string().max(255),
      mimeType: z.string().max(50).refine((v) => v.startsWith("image/"), { message: "Must be an image" }),
      dataBase64: z.string().max(15 * 1024 * 1024), // 15 MB base64 limit
    }))
    .mutation(async ({ ctx, input }) => {
      const ext = input.filename.split(".").pop()?.toLowerCase() ?? "jpg";
      const randomSuffix = Math.random().toString(36).slice(2, 10);
      const callerId = ctx.opsCaller.id;
      const fileKey = `ops-chat-photos/${callerId}/${Date.now()}-${randomSuffix}.${ext}`;
      const buffer = Buffer.from(input.dataBase64, "base64");
      if (buffer.byteLength > 12 * 1024 * 1024) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Image too large (max 12 MB)" });
      }
      const { url } = await storagePut(fileKey, buffer, input.mimeType);
      return { url };
    }),

  /**
   * Get unread message counts per channel for the current caller.
   * Returns count of messages with id > caller's lastReadMessageId.
   */
  getUnreadCounts: opsChatProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { urgent: 0, dispatch: 0, general: 0, cleaners: 0 };
    const callerId = ctx.opsCaller.id;
    const channels = ["urgent", "dispatch", "general", "cleaners"] as const;
    const result: Record<string, number> = {};
    const { gt: gtOp } = await import("drizzle-orm");
    for (const ch of channels) {
      // Get caller's last read message id for this channel
      const readRow = await db
        .select({ lastReadMessageId: opsChatReads.lastReadMessageId })
        .from(opsChatReads)
        .where(and(eq(opsChatReads.callerId, callerId), eq(opsChatReads.channel, ch)))
        .limit(1);
      const lastRead = readRow[0]?.lastReadMessageId ?? 0;
      // Count messages after that
      const rows = await db
        .select({ id: opsChatMessages.id })
        .from(opsChatMessages)
        .where(and(eq(opsChatMessages.channel, ch), gtOp(opsChatMessages.id, lastRead)));
      result[ch] = rows.length;
    }
    return result as { urgent: number; dispatch: number; general: number; cleaners: number };
  }),

  /**
   * Get all data needed for the MIB Command Chat view.
   */
  getCommandChatData: opsChatProcedure.query(async () => {
    const db = await getDb();
    if (!db) return { snapshot: { issue: 0, soon: 0, progress: 0, complete: 0, assigned: 0 }, alerts: [], pinnedJobs: [], autoRaised: [], manualIssues: [], unassignedJobs: [] };

    const today = todayDateString();
    const jobs = await db
      .select({
        id: cleanerJobs.id,
        customerName: cleanerJobs.customerName,
        jobAddress: cleanerJobs.jobAddress,
        serviceType: cleanerJobs.serviceType,
        jobStatus: cleanerJobs.jobStatus,
        flagged: cleanerJobs.flagged,
        issueNote: cleanerJobs.issueNote,
        serviceDateTime: cleanerJobs.serviceDateTime,
        teamName: cleanerJobs.teamName,
        teamId: cleanerJobs.teamId,
        cleanerProfileId: cleanerJobs.cleanerProfileId,
      })
      .from(cleanerJobs)
      .where(and(eq(cleanerJobs.jobDate, today), ne(cleanerJobs.bookingStatus, "rescheduled"), ne(cleanerJobs.bookingStatus, "cancelled")))
      .orderBy(cleanerJobs.serviceDateTime);

    // Open issue flags for auto-raised issues panel
    const jobIds = jobs.map((j) => j.id);
    const openFlags = jobIds.length > 0
      ? await db
          .select({
            id: issueFlags.id,
            cleanerJobId: issueFlags.cleanerJobId,
            note: issueFlags.issueNote,
            raisedBy: issueFlags.flaggedByName,
            createdAt: issueFlags.flaggedAt,
          })
          .from(issueFlags)
          .where(and(isNull(issueFlags.resolvedAt), or(...jobIds.map((id) => eq(issueFlags.cleanerJobId, id)))))
          .orderBy(desc(issueFlags.flaggedAt))
      : [];

    // Build snapshot counts
    const snapshot = { issue: 0, soon: 0, progress: 0, complete: 0, assigned: 0 };
    for (const j of jobs) {
      const s = toPriorityStatus(j.jobStatus, j.flagged);
      snapshot[s] = (snapshot[s] ?? 0) + 1;
    }

    // General issues posted via Open Issue chip (filter out resolved ones via metadata)
    const generalIssuesRaw = await db
      .select({
        id: opsChatMessages.id,
        body: opsChatMessages.body,
        metadata: opsChatMessages.metadata,
        createdAt: opsChatMessages.createdAt,
        authorName: opsChatMessages.authorName,
      })
      .from(opsChatMessages)
      .where(eq(opsChatMessages.quickAction, "general_issue"))
      .orderBy(desc(opsChatMessages.createdAt))
      .limit(20);
    // Filter out resolved ones (resolvedAt stored in metadata JSON)
    const generalIssues = generalIssuesRaw.filter((gi) => {
      try { const m = JSON.parse(gi.metadata ?? "{}"); return !m.resolvedAt; } catch { return true; }
    }).slice(0, 10);

    // Pending reminders (not yet fired)
    const pendingReminders = await db
      .select({ id: opsReminders.id, body: opsReminders.body, triggerAt: opsReminders.triggerAt })
      .from(opsReminders)
      .where(and(isNull(opsReminders.firedAt), eq(opsReminders.channel, "command")))
      .orderBy(opsReminders.triggerAt);

    // Live alerts: flagged jobs + starting-soon jobs (within 90 min)
    const now = Date.now();
    const alerts: Array<{
      type: "issue" | "soon" | "general_issue";
      jobId: number;
      title: string;
      body: string;
      source: string;
      ts: number;
      messageId?: number;
      resolvedAt?: number | null;
    }> = [];

    const flaggedAtByJobId: Record<number, number> = {};
    for (const f of openFlags) {
      if (f.cleanerJobId && !flaggedAtByJobId[f.cleanerJobId]) {
        flaggedAtByJobId[f.cleanerJobId] = new Date(f.createdAt as string | number | Date).getTime();
      }
    }

    for (const j of jobs) {
      const status = toPriorityStatus(j.jobStatus, j.flagged);
      if (status === "issue") {
        alerts.push({
          type: "issue",
          jobId: j.id,
          title: `Issue raised in ${j.customerName ?? j.jobAddress}`,
          body: j.issueNote ?? "Issue flagged — check job thread.",
          source: j.customerName ?? j.jobAddress ?? "Unknown",
          ts: flaggedAtByJobId[j.id] ?? now,
        });
      } else if (status === "soon") {
        const jobMs = j.serviceDateTime ? new Date(j.serviceDateTime).getTime() : 0;
        const minutesUntil = Math.round((jobMs - now) / 60_000);
        const startTime = jobMs ? new Date(jobMs).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" }) : null;
        const timeLabel = minutesUntil > 0 ? `in ${minutesUntil} min` : startTime ? `at ${startTime}` : "soon";
        const bodyParts = [j.serviceType ?? "Cleaning", j.teamName ?? null].filter(Boolean);
        alerts.push({
          type: "soon",
          jobId: j.id,
          title: `🗓 ${j.customerName ?? j.jobAddress} — starts ${timeLabel}`,
          body: bodyParts.join(" · "),
          source: j.teamName ?? "Dispatch",
          ts: jobMs || now,
        });
      }
    }

    // Manual issues — built separately for the right panel (NOT added to alerts)
    const manualIssues = generalIssues.map((gi) => {
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(gi.metadata ?? "{}"); } catch { /* ignore */ }
      const issueTitle = (meta.issueCustomer as string) || (meta.issueTitle as string) || gi.body.split("\n")[0] || "General Issue";
      const issueNote = (meta.issueNote as string) ||
        [meta.issueSeverity ? `Severity: ${meta.issueSeverity}` : null, meta.issueTeam ? `Team: ${meta.issueTeam}` : null, meta.issueCustomer ? `Customer: ${meta.issueCustomer}` : null].filter(Boolean).join(" · ") ||
        "";
      const jobTitle = (meta.jobTitle as string | null) ?? null;
      return {
        messageId: gi.id,
        title: issueTitle,
        note: issueNote,
        jobTitle,
        sourceBody: (meta.sourceMessageBody as string | null) ?? null,
        authorName: gi.authorName ?? "Team",
        ts: gi.createdAt ? new Date(gi.createdAt).getTime() : now,
      };
    });

    // Pinned day status cards
    const pinnedJobs = jobs.map((j) => ({
      id: j.id,
      name: j.customerName ?? j.jobAddress ?? "Job",
      time: j.serviceDateTime
        ? new Date(j.serviceDateTime).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" })
        : "--",
      status: toPriorityStatus(j.jobStatus, j.flagged),
      address: j.jobAddress ?? "",
    }));

    // Auto-raised issues with job info
    const autoRaised = openFlags.map((f) => {
      const job = jobs.find((j) => j.id === f.cleanerJobId);
      return {
        flagId: f.id,
        jobId: f.cleanerJobId,
        jobName: job?.customerName ?? job?.jobAddress ?? "Unknown Job",
        note: f.note ?? "Issue flagged",
        raisedBy: f.raisedBy ?? "Team",
        ts: f.createdAt ? new Date(f.createdAt).getTime() : now,
      };
    });

    // Cleaner status updates from today
    const cleanerStatusesRaw = await db
      .select({
        id: opsChatMessages.id,
        body: opsChatMessages.body,
        metadata: opsChatMessages.metadata,
        createdAt: opsChatMessages.createdAt,
        dbCleanerJobId: opsChatMessages.cleanerJobId,
        // Pull live fields directly from cleanerJobs
        jobEtaTimestamp: cleanerJobs.etaTimestamp,
        jobIssueNote: cleanerJobs.issueNote,
        jobCustomerName: cleanerJobs.customerName,
        jobAddress: cleanerJobs.jobAddress,
        jobStatus: cleanerJobs.jobStatus,
        jobCleanerName: cleanerJobs.cleanerName,
        jobStatusChangedAt: sql<number | null>`(
          SELECT UNIX_TIMESTAMP(MAX(jsh.changedAt)) * 1000
          FROM job_status_history jsh
          WHERE jsh.cleanerJobId = ${cleanerJobs.id}
        )`.as("jobStatusChangedAt"),
      })
      .from(opsChatMessages)
      .leftJoin(cleanerJobs, sql`JSON_UNQUOTE(JSON_EXTRACT(${opsChatMessages.metadata}, '$.cleanerJobId')) = ${cleanerJobs.id}`)
      .where(eq(opsChatMessages.quickAction, "cleaner_status"))
      .orderBy(desc(opsChatMessages.createdAt))
      .limit(30);

    // Keep only today's entries, then deduplicate: one card per cleaner+job (most recent wins)
    const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
    const seenCleanerJob = new Set<string>();
    const cleanerStatuses = cleanerStatusesRaw
      .filter(r => r.createdAt && new Date(r.createdAt).getTime() >= todayStart.getTime())
      .filter(r => {
        let meta: Record<string, unknown> = {};
        try { meta = JSON.parse(r.metadata ?? "{}"); } catch { /* ignore */ }
        // Use DB cleanerJobId column (reliable) + cleanerName from metadata for dedup key
        const jobId = r.dbCleanerJobId ?? (meta.cleanerJobId as number | null) ?? 0;
        const cleanerName = (meta.cleanerName as string) ?? "";
        const key = `${cleanerName}-${jobId}`;
        if (seenCleanerJob.has(key)) return false;
        seenCleanerJob.add(key);
        return true;
      })
      .map(r => {
        let meta: Record<string, unknown> = {};
        try { meta = JSON.parse(r.metadata ?? "{}"); } catch { /* ignore */ }
        // Use live jobStatus from cleanerJobs as authoritative — falls back to metadata
        const status = r.jobStatus ?? (meta.status as string) ?? "";
        const rawIssueNote = r.jobIssueNote ?? (meta.issueNote as string | null) ?? null;
        // Derive label/emoji from live status
        const STATUS_META: Record<string, { emoji: string; label: string }> = {
          on_the_way:        { emoji: "🚗", label: "On the way" },
          arrived:           { emoji: "🟢", label: "Arrived" },
          in_progress:       { emoji: "🧹", label: "In progress" },
          running_late:      { emoji: "⏰", label: "Running late" },
          issue_at_property: { emoji: "🚨", label: "Issue at property" },
          completed:         { emoji: "✅", label: "Completed" },
          finishing_up:      { emoji: "🏁", label: "Finishing up" },
          wrapping_up:       { emoji: "📦", label: "Wrapping up" },
        };
        const sm = STATUS_META[status];
        // issueNote is overloaded: for on_the_way/running_late it stores the ETA string.
        // Build etaLabel from: live etaTimestamp → meta.etaLabel → rawIssueNote (ETA string)
        let etaLabel: string | null = null;
        if (r.jobEtaTimestamp && r.jobEtaTimestamp > Date.now()) {
          etaLabel = new Date(r.jobEtaTimestamp).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" });
        } else if ((meta.etaLabel as string | null)) {
          etaLabel = meta.etaLabel as string;
        } else if ((status === "on_the_way" || status === "running_late") && rawIssueNote) {
          etaLabel = rawIssueNote;
        }
        // Only surface issueNote as an issue for issue_at_property
        const issueNote = status === "issue_at_property" ? rawIssueNote : null;
        return {
          id: r.id,
          cleanerName: (meta.cleanerName as string) ?? "Cleaner",
          status,
          label: sm?.label ?? (meta.label as string) ?? "",
          emoji: sm?.emoji ?? (meta.emoji as string) ?? "🟡",
          customerName: r.jobCustomerName ?? (meta.customerName as string | null) ?? null,
          jobAddress: r.jobAddress ?? (meta.jobAddress as string | null) ?? null,
          etaLabel,
          etaTimestamp: r.jobEtaTimestamp ?? null,
          issueNote,
          cleanerJobId: (meta.cleanerJobId as number | null) ?? null,
          ts: r.jobStatusChangedAt ?? (r.createdAt ? new Date(r.createdAt).getTime() : now),
          // SMS auto-detection fields
          detectedFromSms: !!(meta.detectedFromSms as boolean | undefined),
          smsText: (meta.smsText as string | null) ?? null,
          // Test panel flag — call should go to test number, not real client
          isTestCard: !!(meta.isTestCard as boolean | undefined),
        };
      });

    // Inject stale ETA alerts from posted stale_eta messages (today only)
    const todayStartMs = new Date().setHours(0, 0, 0, 0);
    const staleEtaMsgs = await db
      .select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata, cleanerJobId: opsChatMessages.cleanerJobId, createdAt: opsChatMessages.createdAt })
      .from(opsChatMessages)
      .where(and(eq(opsChatMessages.quickAction, "stale_eta"), gte(opsChatMessages.createdAt, new Date(todayStartMs))))
      .orderBy(opsChatMessages.createdAt);
    const todayJobIds = new Set(jobs.map(j => j.id));
    const jobStatusMap = new Map(jobs.map(j => [j.id, j.jobStatus]));
    for (const msg of staleEtaMsgs) {
      let meta2: Record<string, unknown> = {};
      try { meta2 = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
      const jobId2 = (meta2.cleanerJobId as number | null) ?? msg.cleanerJobId ?? 0;
      // Skip if this job is not in today's jobs
      if (!jobId2 || !todayJobIds.has(jobId2)) continue;
      const currentStatus = jobId2 ? jobStatusMap.get(jobId2) : undefined;
      // Skip if cleaner has since moved past on_the_way
      if (currentStatus && currentStatus !== "on_the_way" && currentStatus !== "running_late") continue;
      const cleanerName2 = (meta2.cleanerName as string) ?? "Team";
      const customerName2 = (meta2.customerName as string | null) ?? null;
      const etaStr2 = (meta2.etaStr as string | null) ?? null;
      alerts.unshift({
        type: "stale_eta" as any,
        jobId: (meta2.cleanerJobId as number | null) ?? msg.cleanerJobId ?? 0,
        title: `🚗⚠️ ${cleanerName2} — ETA passed`,
        body: `${customerName2 ? `For ${customerName2}` : "Still on the way"}${etaStr2 ? ` · ETA was ${etaStr2}` : ""}`,
        source: cleanerName2,
        ts: new Date(msg.createdAt).getTime(),
      });
    }
    // Inject no-show alerts from posted noshow_alert messages (today only)
    const noshowMsgs = await db
      .select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata, cleanerJobId: opsChatMessages.cleanerJobId, createdAt: opsChatMessages.createdAt })
      .from(opsChatMessages)
      .where(and(eq(opsChatMessages.quickAction, "noshow_alert"), gte(opsChatMessages.createdAt, new Date(todayStartMs))))
      .orderBy(opsChatMessages.createdAt);
    for (const msg of noshowMsgs) {
      let meta3: Record<string, unknown> = {};
      try { meta3 = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
      const jobId3 = (meta3.cleanerJobId as number | null) ?? msg.cleanerJobId ?? 0;
      if (!jobId3 || !todayJobIds.has(jobId3)) continue;
      const currentStatus3 = jobStatusMap.get(jobId3);
      // Clear once cleaner has checked in or is on the way (including running_late)
      if (currentStatus3 && ["on_the_way", "running_late", "arrived", "in_progress", "completed"].includes(currentStatus3)) continue;
      const cleanerName3 = (meta3.cleanerName as string) ?? "Team";
      const customerName3 = (meta3.customerName as string | null) ?? null;
      const timeStr3 = (meta3.timeStr as string | null) ?? null;
      alerts.unshift({
        type: "noshow_alert" as any,
        jobId: jobId3,
        title: `🚨 ${cleanerName3} — no check-in`,
        body: `${customerName3 ? `For ${customerName3}` : "No status update"}${timeStr3 ? ` · Scheduled ${timeStr3}` : ""}`,
        source: cleanerName3,
        ts: new Date(msg.createdAt).getTime(),
      });
    }
    const cleanerStatusesFinal = cleanerStatuses;

    // Unassigned jobs: teamId IS NULL, not completed/cancelled/rescheduled, sorted by start time
    const unassignedJobs = jobs
      .filter(j => j.teamId == null && j.jobStatus !== 'completed')
      .map(j => {
        const jobMs = j.serviceDateTime ? new Date(j.serviceDateTime).getTime() : 0;
        const minutesUntil = jobMs ? Math.round((jobMs - now) / 60_000) : null;
        const startTime = jobMs ? new Date(jobMs).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'America/New_York' }) : null;
        return {
          id: j.id,
          customerName: j.customerName ?? 'Unknown Client',
          jobAddress: j.jobAddress ?? '',
          serviceType: j.serviceType ?? '',
          startTime,
          startMs: jobMs,
          minutesUntil,
        };
      })
      .sort((a, b) => (a.startMs || 0) - (b.startMs || 0));

    return { snapshot, alerts, pinnedJobs, autoRaised, manualIssues, pendingReminderCount: pendingReminders.length, cleanerStatuses: cleanerStatusesFinal, unassignedJobs };
  }),

  /**
   * Broadcast an SMS message to all active cleaners with a phone number.
   */
  broadcastSmsToCleaners: opsChatProcedure
    .input(z.object({ message: z.string().min(1).max(1000) }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) return { sent: 0, failed: 0, results: [] };
      const profiles = await db
        .select({ id: cleanerProfiles.id, name: cleanerProfiles.name, phone: cleanerProfiles.phone })
        .from(cleanerProfiles)
        .where(eq(cleanerProfiles.isActive, 1));

      const results: Array<{ name: string; phone: string; ok: boolean }> = [];
      for (const p of profiles) {
        if (!p.phone) continue;
        try {
          // Send from CS number so cleaner replies come back on the CS line,
          // not the leads line, and are handled by handleCsInboundMessage.
          await sendSms({ to: p.phone, content: input.message, fromNumberId: ENV.openPhoneCsNumberId || undefined });
          results.push({ name: p.name ?? "Cleaner", phone: p.phone, ok: true });
        } catch {
          results.push({ name: p.name ?? "Cleaner", phone: p.phone, ok: false });
        }
      }
      return { sent: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
    }),

  /**
   * claimLead — mark a lead card in the command channel as claimed by the current user.
   * Updates the opsChatMessages.metadata field and stamps the conversationSession.
   */
  claimLead: opsChatProcedure
    .input(z.object({ messageId: z.number(), sessionId: z.number().optional(), nativeNegotiationId: z.string().trim().min(1).max(128).optional(),
      /** A found lead (no chat card): the claim is saved on its conversation (owner-approved 2026-12-15). */
      foundSessionId: z.number().int().positive().optional() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      if (input.nativeNegotiationId) {
        const { claimNativeThumbtackLead } = await import("./thumbtackNativeClaim");
        const result = await claimNativeThumbtackLead(db, input.nativeNegotiationId, ctx.opsCaller);
        if (result.success) broadcastOpsUpdate("lead_update");
        return result;
      }

      if (input.foundSessionId) {
        const { claimLeadSession } = await import("./leads/leadSessionClaim");
        const result = await claimLeadSession(db, input.foundSessionId, ctx.opsCaller);
        if ("notFound" in result) throw new TRPCError({ code: "NOT_FOUND", message: "Lead not found" });
        if (result.success) broadcastOpsUpdate("lead_update");
        return result;
      }

      const claimedAt = Date.now();
      const claimedBy = ctx.opsCaller.name;

      // Fetch existing metadata to merge
      const [existing] = await db
        .select({ metadata: opsChatMessages.metadata })
        .from(opsChatMessages)
        .where(eq(opsChatMessages.id, input.messageId))
        .limit(1);

      if (!existing) throw new TRPCError({ code: "NOT_FOUND", message: "Message not found" });

      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(existing.metadata ?? "{}"); } catch { /* ignore */ }

      // If already claimed by someone else, don't override
      if (meta.claimedBy) {
        return { success: false, alreadyClaimedBy: meta.claimedBy as string };
      }

      meta.claimedBy = claimedBy;
      meta.claimedAt = claimedAt;

      await db
        .update(opsChatMessages)
        .set({ metadata: JSON.stringify(meta) })
        .where(eq(opsChatMessages.id, input.messageId));

      // Also stamp the conversation session if sessionId provided
      // This syncs the claim to the Lead List (which reads assignedAgentId + assignedAgentName).
      if (input.sessionId) {
        // Resolve the integer agentId from the agents table so the Lead List
        // agent-filter (which uses assignedAgentId) works correctly.
        let agentIntId: number | null = null;
        if (!ctx.opsCaller.isOwner) {
          // opsCaller.id is String(agent.agentId) for agent sessions
          const parsed = parseInt(ctx.opsCaller.id, 10);
          if (!isNaN(parsed)) agentIntId = parsed;
        } else {
          // Owner claim: resolve agentId by matching name in the agents table
          const [ownerAgent] = await db
            .select({ id: agents.id })
            .from(agents)
            .where(eq(agents.name, claimedBy))
            .limit(1);
          if (ownerAgent) agentIntId = ownerAgent.id;
        }
        await db
          .update(conversationSessions)
          .set({
            assignedAgentName: claimedBy,
            ...(agentIntId !== null ? { assignedAgentId: agentIntId } : {}),
          })
          .where(eq(conversationSessions.id, input.sessionId))
          .catch(() => {}); // non-fatal
      }

      // Broadcast lead update so all agents see the claim immediately
      broadcastOpsUpdate("lead_update");

      return { success: true, claimedBy, claimedAt };
    }),

  /**
   * unclaimLead — remove the current agent's claim from a Command Chat lead.
   */
  unclaimLead: opsChatProcedure
    .input(z.object({ messageId: z.number(), sessionId: z.number().optional(),
      /** A found lead (no chat card): the claim is removed from its conversation (owner-approved 2026-12-15). */
      foundSessionId: z.number().int().positive().optional() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      if (input.foundSessionId) {
        const { unclaimLeadSession } = await import("./leads/leadSessionClaim");
        const result = await unclaimLeadSession(db, input.foundSessionId, ctx.opsCaller);
        if (!result.success) throw new TRPCError({ code: "FORBIDDEN", message: `Lead is claimed by ${result.claimedBy}` });
        broadcastOpsUpdate("lead_update");
        return { success: true };
      }
      const [existing] = await db
        .select({ metadata: opsChatMessages.metadata })
        .from(opsChatMessages)
        .where(eq(opsChatMessages.id, input.messageId))
        .limit(1);
      if (!existing) throw new TRPCError({ code: "NOT_FOUND", message: "Message not found" });
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(existing.metadata ?? "{}"); } catch { /* ignore */ }
      if (meta.claimedBy && meta.claimedBy !== ctx.opsCaller.name) {
        throw new TRPCError({ code: "FORBIDDEN", message: `Lead is claimed by ${String(meta.claimedBy)}` });
      }
      delete meta.claimedBy;
      delete meta.claimedAt;
      await db.update(opsChatMessages).set({ metadata: JSON.stringify(meta) }).where(eq(opsChatMessages.id, input.messageId));
      if (input.sessionId) {
        await db
          .update(conversationSessions)
          .set({ assignedAgentId: null, assignedAgentName: null })
          .where(and(eq(conversationSessions.id, input.sessionId), eq(conversationSessions.assignedAgentName, ctx.opsCaller.name)));
      }
      broadcastOpsUpdate("lead_update");
      return { success: true };
    }),

  /**
   * openIssue — post a general (non-job-specific) issue card to the command channel.
   */
  openIssue: opsChatProcedure
    .input(z.object({
      channel: z.string().default("command"),
      title: z.string().min(1).max(200),
      note: z.string().max(2000).optional(),
      jobId: z.number().int().positive().optional(),
      authorName: z.string().min(1).max(128),
      /** If provided, resolve this existing issue message instead of creating a new one */
      messageId: z.number().int().positive().optional(),
      /** Resolution note when resolving a general_issue */
      resolutionNote: z.string().max(2000).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      // Resolve an existing general_issue
      if (input.messageId && input.title === "__resolve__") {
        const [existing] = await db
          .select({ metadata: opsChatMessages.metadata, channel: opsChatMessages.channel })
          .from(opsChatMessages)
          .where(eq(opsChatMessages.id, input.messageId))
          .limit(1);
        let meta: Record<string, unknown> = {};
        try { meta = JSON.parse(existing?.metadata ?? "{}"); } catch { /* ignore */ }
        meta.resolvedAt = Date.now();
        meta.resolvedBy = input.authorName;
        meta.resolutionNote = input.resolutionNote ?? null;
        await db.update(opsChatMessages).set({ metadata: JSON.stringify(meta) }).where(eq(opsChatMessages.id, input.messageId));

        // Persist resolved state to issue_ownership so it survives page reloads
        const manualIssueKey = `manual-${input.messageId}`;
        await db
          .insert(issueOwnership)
          .values({ issueKey: manualIssueKey, resolvedAt: Date.now(), resolvedBy: input.authorName })
          .onDuplicateKeyUpdate({ set: { resolvedAt: Date.now(), resolvedBy: input.authorName } });

        // Post a styled issue_resolved card to the same channel
        const issueTitle = (meta.issueTitle as string) ?? "Issue";
        const issueNote = (meta.issueNote as string | null) ?? null;
        const jobTitle = (meta.jobTitle as string | null) ?? null;
        const resolvedMeta = JSON.stringify({
          issueTitle,
          issueNote,
          jobTitle,
          resolutionNote: input.resolutionNote ?? null,
          resolvedBy: input.authorName,
          resolvedAt: Date.now(),
        });
        await db.insert(opsChatMessages).values({
          channel: existing?.channel ?? input.channel,
          authorName: input.authorName,
          authorRole: "office",
          body: `✅ Issue resolved by ${input.authorName}${input.resolutionNote ? ": " + input.resolutionNote : ""}`,
          quickAction: "issue_resolved",
          metadata: resolvedMeta,
        });

        return { messageId: input.messageId };
      }

      // Optionally look up job name for the tag
      let jobTitle: string | null = null;
      if (input.jobId) {
        const [job] = await db
          .select({ customerName: cleanerJobs.customerName, jobAddress: cleanerJobs.jobAddress })
          .from(cleanerJobs)
          .where(eq(cleanerJobs.id, input.jobId))
          .limit(1);
        jobTitle = job?.customerName ?? job?.jobAddress ?? null;
      }

      const meta = JSON.stringify({
        issueTitle: input.title,
        issueNote: input.note ?? null,
        jobId: input.jobId ?? null,
        jobTitle,
      });

      await db.insert(opsChatMessages).values({
        channel: input.channel,
        authorName: input.authorName,
        authorRole: "office",
        body: input.note ? `${input.title}\n${input.note}` : input.title,
        quickAction: "general_issue",
        metadata: meta,
      });

      return { success: true };
    }),

  /**
   * setReminder — schedule a reminder to be posted to the channel at a future time.
   */
  setReminder: opsChatProcedure
    .input(z.object({
      channel: z.string().default("command"),
      body: z.string().min(1).max(1000),
      authorName: z.string().min(1).max(128),
      triggerAt: z.number().int().positive(), // UTC epoch ms
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      await db.insert(opsReminders).values({
        channel: input.channel,
        body: input.body,
        authorName: input.authorName,
        triggerAt: input.triggerAt,
        callerId: ctx.opsCaller.id,
      });

      return { success: true };
    }),

  /**
   * pinNote — upsert the active sticky note for a channel.
   * Dismisses any existing active pin before creating the new one.
   */
  pinNote: opsChatProcedure
    .input(z.object({
      channel: z.string().default("command"),
      body: z.string().min(1).max(2000),
      authorName: z.string().min(1).max(128),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      // Dismiss any existing active pin for this channel
      await db
        .update(channelPins)
        .set({ dismissedAt: new Date() })
        .where(and(eq(channelPins.channel, input.channel), isNull(channelPins.dismissedAt)));

      await db.insert(channelPins).values({
        channel: input.channel,
        body: input.body,
        authorName: input.authorName,
      });

      return { success: true };
    }),

  /**
   * dismissPin — dismiss the active sticky note for a channel.
   */
  dismissPin: opsChatProcedure
    .input(z.object({ channel: z.string().default("command") }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      await db
        .update(channelPins)
        .set({ dismissedAt: new Date() })
        .where(and(eq(channelPins.channel, input.channel), isNull(channelPins.dismissedAt)));

      return { success: true };
    }),

  /**
   * getChannelPin — fetch the active sticky note for a channel (null if none).
   */
  getChannelPin: opsChatProcedure
    .input(z.object({ channel: z.string().default("command") }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return null;

      const [pin] = await db
        .select()
        .from(channelPins)
        .where(and(eq(channelPins.channel, input.channel), isNull(channelPins.dismissedAt)))
        .orderBy(desc(channelPins.createdAt))
        .limit(1);

      if (!pin) return null;
      return {
        id: pin.id,
        // A pinned message is saved with a hidden link to it; older screens show just the text.
        body: slackChat.readPinBody(pin.body).body,
        authorName: pin.authorName,
        createdAt: pin.createdAt.getTime(),
      };
    }),

  /**
   * announceBooking — post a celebratory booking announcement card to the command channel.
   */
  announceBooking: opsChatProcedure
    .input(z.object({
      channel: z.string().default("command"),
      personName: z.string().min(1).max(128),
      amount: z.string().max(32).optional(),
      note: z.string().max(500).optional(),
      bookedAmount: z.number().int().positive().max(MAX_MANUAL_BOOKING_DOLLARS).optional(),
      authorName: z.string().min(1).max(128),
    }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      const hasManualHeaderBooking = input.bookedAmount !== undefined;
      const amount = input.bookedAmount === undefined ? input.amount : `$${input.bookedAmount.toLocaleString()}`;
      const bookedByAgentMetricId = hasManualHeaderBooking && !ctx.opsCaller.isOwner && /^\d+$/.test(ctx.opsCaller.id)
        ? Number(ctx.opsCaller.id)
        : null;
      const meta = JSON.stringify({
        personName: input.personName,
        amount: amount ?? null,
        note: input.note ?? null,
        manualHeaderBooking: hasManualHeaderBooking,
        bookedAmount: hasManualHeaderBooking ? input.bookedAmount : null,
        bookedByAgentMetricId: Number.isSafeInteger(bookedByAgentMetricId) && bookedByAgentMetricId! > 0 ? bookedByAgentMetricId : null,
        bookedByAgentMetricName: hasManualHeaderBooking ? ctx.opsCaller.name : null,
      });

      const body = amount
        ? `🎉 New booking! ${input.personName} — ${amount}${input.note ? ` · ${input.note}` : ""}`
        : `🎉 New booking! ${input.personName}${input.note ? ` · ${input.note}` : ""}`;

      await db.insert(opsChatMessages).values({
        channel: input.channel,
        authorName: input.authorName,
        authorRole: "office",
        body,
        quickAction: "announce_booking",
        metadata: meta,
      });

      // Broadcast so all agents see the celebration card immediately
      broadcastOpsUpdate("new_message", { channel: input.channel });

      return { success: true, manualHeaderBooking: hasManualHeaderBooking };
    }),

  /**
   * getLatestCelebration — returns the most recent announce_booking message
   * in the command channel so clients can detect new celebrations via polling.
   */
  getLatestCelebration: opsChatProcedure
    .query(async () => {
      const db = await getDb();
      if (!db) return null;
      const rows = await db
        .select({ id: opsChatMessages.id, createdAt: opsChatMessages.createdAt })
        .from(opsChatMessages)
        .where(
          and(
            eq(opsChatMessages.channel, "command"),
            eq(opsChatMessages.quickAction, "announce_booking")
          )
        )
        .orderBy(desc(opsChatMessages.createdAt))
        .limit(1);
      return rows[0] ?? null;
    }),

  /**
   * Transcribe a voice note recorded in the browser.
   * Accepts base64-encoded audio (webm/mp3/wav) and returns the transcript text.
   */
  transcribeVoiceNote: opsChatProcedure
    .input(
      z.object({
        dataBase64: z.string().min(1),
        mimeType: z.string().default("audio/webm"),
      })
    )
    .mutation(async ({ input }) => {
      // Upload audio to S3 first so Whisper can fetch it via URL
      const audioBuffer = Buffer.from(input.dataBase64, "base64");
      const key = `voice-notes/${Date.now()}-${Math.random().toString(36).slice(2)}.webm`;
      const { url } = await storagePut(key, audioBuffer, input.mimeType);
      const result = await transcribeAudio({ audioUrl: url });
      if ("error" in result) {
        const detail = result.details ? ` (${result.details})` : "";
        console.error(`[transcribeVoiceNote] Whisper error: ${result.error}${detail}`);
        throw new Error(`${result.error}${detail}`);
      }
      return { text: result.text ?? "" };
    }),

  /**
   * Toggle an emoji reaction on a message.
   * If the caller already reacted with this emoji, remove it (toggle off).
   * Otherwise, insert it.
   */
  toggleReaction: opsChatProcedure
    .input(z.object({
      messageId: z.number().int().positive(),
      emoji: z.string().max(8),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return { action: "none" };
      const callerId = ctx.opsCaller.id;
      const callerName = ctx.opsCaller.name;
      // Check if reaction already exists
      const existing = await db
        .select({ id: opsChatReactions.id })
        .from(opsChatReactions)
        .where(
          and(
            eq(opsChatReactions.messageId, input.messageId),
            eq(opsChatReactions.callerId, callerId),
            eq(opsChatReactions.emoji, input.emoji),
          )
        )
        .limit(1);
      if (existing.length > 0) {
        await db.delete(opsChatReactions).where(eq(opsChatReactions.id, existing[0].id));
        broadcastOpsUpdate("reaction_update");
        return { action: "removed" };
      } else {
        await db.insert(opsChatReactions).values({
          messageId: input.messageId,
          callerId,
          callerName,
          emoji: input.emoji,
        });
        broadcastOpsUpdate("reaction_update");
        return { action: "added" };
      }
    }),

  /**
   * Get all reactions for a set of message IDs.
   * Used to hydrate reaction pills on load.
   */
  // NOTE: This is intentionally a mutation (not a query) so that the message IDs
  // are sent in the POST body rather than the URL. With hundreds of IDs, a GET
  // request would exceed nginx's URI size limit (HTTP 414).
  getReactions: opsChatProcedure
    .input(z.object({
      messageIds: z.array(z.number().int().positive()).max(1000),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) return { reactions: [] };
      if (input.messageIds.length === 0) return { reactions: [] };
      const { inArray } = await import("drizzle-orm");
      const rows = await db
        .select({
          messageId: opsChatReactions.messageId,
          callerId: opsChatReactions.callerId,
          callerName: opsChatReactions.callerName,
          emoji: opsChatReactions.emoji,
        })
        .from(opsChatReactions)
        .where(inArray(opsChatReactions.messageId, input.messageIds));
      return { reactions: rows };
    }),

  // ── Typing presence ──────────────────────────────────────────────────────────
  // In-memory store: channelKey → Map<callerId, { name, expiresAt }>
  // This is intentionally in-memory (no DB) — typing state is ephemeral.
  setTyping: opsChatProcedure
    .input(z.object({
      channelKey: z.string().max(120), // e.g. "general" or "job:12345"
      isTyping: z.boolean(),
    }))
    .mutation(async ({ ctx, input }) => {
      // "Typing…" in a private conversation is only shared between its two people (owner-approved 2026-12-12).
      if (input.channelKey.startsWith("dm:")) {
        const { identity } = await slackChatContext(ctx);
        if (!slackChat.typingKeyAllowed(input.channelKey, identity)) return { ok: true };
      }
      const callerId = ctx.opsCaller.id;
      const name = ctx.opsCaller.name;
      if (input.isTyping) markTyping(input.channelKey, callerId, name, PERSON_TYPING_MS);
      else clearTyping(input.channelKey, callerId);
      return { ok: true };
    }),

  getTyping: opsChatProcedure
    .input(z.object({
      channelKey: z.string().max(120),
    }))
    .query(async ({ ctx, input }) => {
      if (input.channelKey.startsWith("dm:")) {
        const { identity } = await slackChatContext(ctx);
        if (!slackChat.typingKeyAllowed(input.channelKey, identity)) return { typers: [] };
      }
      // `agents`: which of them are AI teammates working on an answer (owner-approved 2026-12-20), shown with their photo.
      // `calls`: a board teammate's call ringing or under way here (owner-approved 2026-12-30, ./maya/liveCalls).
      const calls = liveCallsFor(input.channelKey);
      const typing = typersFor(input.channelKey, ctx.opsCaller.id);
      return calls.length ? { ...typing, calls } : typing;
    }),

  /**
   * updateIssueNote — add or edit the note on an issue flag (visible on the card).
   */
  updateIssueNote: opsChatProcedure
    .input(z.object({
      flagId: z.number().int().positive(),
      note: z.string().max(2000),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.update(issueFlags).set({ issueNote: input.note }).where(eq(issueFlags.id, input.flagId));
      return { success: true };
    }),

  /**
   * setReminderWithCaller — schedule a reminder and store the callerId so we can
   * deliver the popup to the right person.
   */
  setReminderWithCaller: opsChatProcedure
    .input(z.object({
      channel: z.string().default("command"),
      body: z.string().min(1).max(1000),
      authorName: z.string().min(1).max(128),
      triggerAt: z.number().int().positive(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.insert(opsReminders).values({
        channel: input.channel,
        body: input.body,
        authorName: input.authorName,
        triggerAt: input.triggerAt,
        callerId: ctx.opsCaller.id,
      });
      return { success: true };
    }),

  /**
   * getDueReminders — returns reminders that have fired but not been dismissed/snoozed
   * for the current caller. Polled every 30s by the client.
   */
  getDueReminders: opsChatProcedure
    .query(async ({ ctx }) => {
      const db = await getDb();
      if (!db) return { reminders: [] };
      const callerId = ctx.opsCaller.id;
      const now = Date.now();
      try {
        // Reminders a board teammate set for this person by name (owner-approved 2026-12-19), whichever way they signed in.
        const names = new Set([ctx.opsCaller.name]);
        const agent = await getAgentFromRequest(ctx.req).catch(() => null);
        if (agent?.agentName) names.add(agent.agentName);
        else {
          // Signed in with a full name only ("Diane Ruiz") while the staff list has a shorter one ("Diane"): both reach them.
          const staff = await db.select({ name: agents.name }).from(agents).where(eq(agents.isActive, 1)).catch(() => []);
          const staffName = personNamed(ctx.opsCaller.name, (Array.isArray(staff) ? staff : []).map((row: { name: string | null }) => row.name ?? ""));
          if (staffName) names.add(staffName);
        }
        const owners = [callerId, ...Array.from(names).filter((name) => name?.trim()).map(reminderOwnerKey)];
        const rows = await db
          .select()
          .from(opsReminders)
          .where(
            and(
              inArray(opsReminders.callerId, owners),
              lte(opsReminders.triggerAt, now),
              isNull(opsReminders.dismissedAt),
              // not snoozed or snooze has expired
              or(isNull(opsReminders.snoozedUntil), lte(opsReminders.snoozedUntil, now))
            )
          );
        return { reminders: rows };
      } catch (e) {
        // DB hiccup — return empty rather than crashing the server
        console.error('[getDueReminders] DB error, returning empty:', e);
        return { reminders: [] };
      }
    }),

  /**
   * dismissReminder — mark a reminder as dismissed.
   */
  dismissReminder: opsChatProcedure
    .input(z.object({ reminderId: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.update(opsReminders).set({ dismissedAt: Date.now() }).where(eq(opsReminders.id, input.reminderId));
      return { success: true };
    }),

  /**
   * snoozeReminder — snooze a reminder by N minutes.
   */
  snoozeReminder: opsChatProcedure
    .input(z.object({
      reminderId: z.number().int().positive(),
      minutes: z.number().int().min(1).max(60),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const snoozedUntil = Date.now() + input.minutes * 60 * 1000;
      // Reset firedAt so it re-fires after snooze, clear dismissedAt
      await db.update(opsReminders).set({ snoozedUntil, firedAt: null, dismissedAt: null }).where(eq(opsReminders.id, input.reminderId));
      return { success: true };
    }),

  /**
   * uploadProfilePhoto — upload a profile photo to S3 and save the URL to the agent's profile.
   * Accepts base64-encoded image data.
   */
  uploadProfilePhoto: opsChatProcedure
    .input(z.object({
      base64Data: z.string().min(1), // base64 encoded image
      mimeType: z.string().default("image/jpeg"),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      const callerId = ctx.opsCaller.id;
      const isOwner = ctx.opsCaller.isOwner;
      const agentEmail = (ctx.opsCaller as { email?: string }).email ?? null;
      const suffix = Date.now().toString(36);
      const ext = input.mimeType.includes("png") ? "png" : input.mimeType.includes("webp") ? "webp" : "jpg";
      const key = `profile-photos/${callerId}-${suffix}.${ext}`;

      const buffer = Buffer.from(input.base64Data, "base64");
      const { url } = await storagePut(key, buffer, input.mimeType);

      if (isOwner) {
        // Owner: store in users table by openId
        await db.update(users).set({ profilePhotoUrl: url }).where(eq(users.openId, callerId));
        // Also sync to agents table by name (owner may have an agents row for presence tracking)
        const ownerName = ctx.opsCaller.name;
        if (ownerName) {
          await db.update(agents).set({ profilePhotoUrl: url }).where(eq(agents.name, ownerName)).catch(() => { /* ignore if no row */ });
        }
      } else if (agentEmail) {
        // Agent: store in agents table by email
        await db.update(agents).set({ profilePhotoUrl: url }).where(eq(agents.email, agentEmail));
      }

      return { url };
    }),

  /**
   * getMyProfile — return the current caller's profile including photo URL.
   */
  getMyProfile: opsChatProcedure
    .query(async ({ ctx }) => {
      const db = await getDb();
      if (!db) return { name: ctx.opsCaller.name, photoUrl: null };
      if (ctx.opsCaller.isOwner) {
        // Owner: read from users table by openId
        const [userRow] = await db.select({ profilePhotoUrl: users.profilePhotoUrl, name: users.name }).from(users).where(eq(users.openId, ctx.opsCaller.id)).limit(1);
        const ownerName = userRow?.name ?? ctx.opsCaller.name;
        // Look up owner's email from agents table by name match
        const [ownerAgent] = await db.select({ email: agents.email }).from(agents).where(eq(agents.name, ownerName)).limit(1);
        let ownerEmail = ownerAgent?.email ?? null;
        if (!ownerEmail) {
          // Partial first-name match fallback
          const allAgents = await db.select({ name: agents.name, email: agents.email }).from(agents);
          const firstName = ownerName.split(/\s+/)[0].toLowerCase();
          ownerEmail = allAgents.find(a => a.email && a.name.toLowerCase().startsWith(firstName))?.email ?? ownerEmail;
        }
        return {
          name: ownerName,
          email: ownerEmail,
          photoUrl: userRow?.profilePhotoUrl ?? null,
        };
      }
      // Agent: read from agents table by email
      const agentEmail = (ctx.opsCaller as { email?: string }).email ?? ctx.opsCaller.id;
      const [agent] = await db.select({ profilePhotoUrl: agents.profilePhotoUrl, name: agents.name }).from(agents).where(eq(agents.email, agentEmail)).limit(1);
      return {
        name: agent?.name ?? ctx.opsCaller.name,
        email: agentEmail,
        photoUrl: agent?.profilePhotoUrl ?? null,
      };
    }),

  /**
   * getCallerProfiles — return photo URLs for a list of caller IDs (for rendering avatars).
   */
  getCallerProfiles: opsChatProcedure
    .input(z.object({ callerIds: z.array(z.string()).max(50) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db || input.callerIds.length === 0) return { profiles: {} };
      const rows = await db
        .select({ email: agents.email, name: agents.name, profilePhotoUrl: agents.profilePhotoUrl })
        .from(agents)
        .where(or(...input.callerIds.map(id => eq(agents.email, id))));
      const profiles: Record<string, { name: string; photoUrl: string | null }> = {};
      for (const row of rows) {
        profiles[row.email] = { name: row.name, photoUrl: row.profilePhotoUrl ?? null };
      }
      return { profiles };
    }),

  /**
   * getAllAgentPhotoMap — return name+photoUrl for ALL agents in one call.
   * Used by OpsChat/CommandChat to build a sender-name → photoUrl lookup map.
   */
  getAllAgentPhotoMap: opsChatProcedure
    .query(async ({ ctx }) => {
      const db = await getDb();
      if (!db) return { photos: {} };
      const rows = await db
        .select({ name: agents.name, profilePhotoUrl: agents.profilePhotoUrl })
        .from(agents)
        .where(eq(agents.isActive, 1));
      const photos: Record<string, string | null> = {};
      for (const row of rows) {
        photos[row.name] = row.profilePhotoUrl ?? null;
      }
      // Also emit each agent's FULL name from the users table as an alias key.
      // This handles cases where messages are stored with the OAuth full name (e.g. "Diane Ruiz")
      // but the agents table only has the short name (e.g. "Diane").
      const allUsers = await db
        .select({ name: users.name, profilePhotoUrl: users.profilePhotoUrl })
        .from(users);
      for (const userRow of allUsers) {
        if (!userRow.name) continue;
        // Find a matching agent by first-name prefix (case-insensitive)
        const firstName = userRow.name.split(/\s+/)[0].toLowerCase();
        const matchingAgent = rows.find(
          r => r.name.toLowerCase().startsWith(firstName) || firstName.startsWith(r.name.toLowerCase())
        );
        if (matchingAgent) {
          const photo = matchingAgent.profilePhotoUrl ?? userRow.profilePhotoUrl ?? null;
          // Emit both the agent short name AND the user full name as keys
          photos[matchingAgent.name] = photo;
          photos[userRow.name] = photo;
        }
      }
      // Also include the owner's photo from users table (owner has no agents row)
      if (ctx.opsCaller.isOwner) {
        const [ownerRow] = await db
          .select({ name: users.name, profilePhotoUrl: users.profilePhotoUrl })
          .from(users)
          .where(eq(users.openId, ctx.opsCaller.id))
          .limit(1);
        if (ownerRow?.name && ownerRow.profilePhotoUrl) {
          photos[ownerRow.name] = ownerRow.profilePhotoUrl;
        }
      }
      return { photos };
    }),

  /**
   * getAgentStatusList — return all active agents with name, photo, and last-seen timestamp.
   * Used by the Agent Status panel in the sidebar.
   */
  getAgentStatusList: opsChatProcedure
    .query(async ({ ctx }) => {
      const db = await getDb();
      if (!db) return { agents: [] };
      const rows = await db
        .select({
          id: agents.id,
          name: agents.name,
          email: agents.email,
          profilePhotoUrl: agents.profilePhotoUrl,
          lastSeenAt: agents.lastSeenAt,
          isAdmin: agents.isAdmin,
          awayStatus: agents.awayStatus,
          awaySetAt: agents.awaySetAt,
          onCallSince: agents.onCallSince,
          onCallCallId: agents.onCallCallId,
        })
        .from(agents)
        .where(eq(agents.isActive, 1))
        .orderBy(agents.name);
      const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
      const agentResults = rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email ?? null,
        photoUrl: r.profilePhotoUrl ?? null,
        lastSeenAt: r.lastSeenAt ? r.lastSeenAt.getTime() : null,
        isAdmin: r.isAdmin === 1,
        awayStatus: r.awayStatus ?? null,
        awaySetAt: r.awaySetAt ? r.awaySetAt.getTime() : null,
        // Auto-expire on-call status after 2h as a TTL safety net for missed webhooks
        onCallSince: r.onCallSince && (Date.now() - r.onCallSince) < TWO_HOURS_MS ? r.onCallSince : null,
      }));
      // If the caller is the owner, mark them as online right now.
      // Match by first-name prefix because OAuth name ("Rohan G") may differ from agents name ("Rohan Gilkes").
      if (ctx.opsCaller.isOwner) {
        const ownerFirstName = ctx.opsCaller.name.split(/\s+/)[0].toLowerCase();
        const ownerIdx = agentResults.findIndex(
          a => a.name.toLowerCase().startsWith(ownerFirstName) || ownerFirstName.startsWith(a.name.toLowerCase())
        );
        if (ownerIdx >= 0) {
          // Owner has an agents row — override lastSeenAt to now so they always appear green
          agentResults[ownerIdx] = { ...agentResults[ownerIdx], lastSeenAt: Date.now() };
        } else {
          // Owner has no agents row — inject from users table
          const [userRow] = await db
            .select({ name: users.name, profilePhotoUrl: users.profilePhotoUrl })
            .from(users)
            .where(eq(users.openId, ctx.opsCaller.id))
            .limit(1);
          if (userRow) {
            agentResults.push({
              id: -1,
              name: userRow.name ?? ctx.opsCaller.name,
              email: undefined as unknown as string,
              photoUrl: userRow.profilePhotoUrl ?? null,
              lastSeenAt: Date.now(),
              isAdmin: true,
              awayStatus: null,
              awaySetAt: null,
              onCallSince: null,
            });
          }
        }
      }
      return { agents: agentResults };
    }),

  // ── Presence Ping ──────────────────────────────────────────

  /**
   * pingPresence — lightweight mutation called every 2 minutes from the client.
   * Updates lastSeenAt for the current caller so their status dot stays green.
   */
  pingPresence: opsChatProcedure
    .mutation(async ({ ctx }) => {
      const db = await getDb();
      if (!db) return { ok: true };
      const now = new Date();
      if (ctx.opsCaller.isOwner) {
        // Owner: update agents row by first-name prefix (OAuth name may differ from agents table name)
        const ownerName = ctx.opsCaller.name;
        if (ownerName) {
          const firstName = ownerName.split(/\s+/)[0];
          await db.update(agents)
            .set({ lastSeenAt: now })
            .where(like(agents.name, `${firstName}%`))
            .execute()
            .catch(() => { /* ignore if no row */ });
        }
      } else {
        // Agent: update by email
        const agentEmail = (ctx.opsCaller as { email?: string }).email;
        if (agentEmail) {
          await db.update(agents)
            .set({ lastSeenAt: now })
            .where(eq(agents.email, agentEmail))
            .execute()
            .catch(() => { /* ignore */ });
        }
      }
      return { ok: true };
    }),

  // ── Direct Messages ──────────────────────────────────────────────────────────

  /**
   * Returns the current caller's stable DM key (agent email).
   * Used by the frontend to identify itself when opening DM threads.
   */
  getMyDmKey: opsChatProcedure
    .query(async ({ ctx }) => {
      const db = await getDb();
      if (!db) return { dmKey: ctx.opsCaller.id };
      if (ctx.opsCaller.isOwner) {
        // Step 1: look up the owner's record in users table to get their display name
        const [userRow] = await db
          .select({ name: users.name })
          .from(users)
          .where(eq(users.openId, ctx.opsCaller.id))
          .limit(1);
        const ownerName = userRow?.name ?? ctx.opsCaller.name;
        // Step 2: try exact name match in agents table
        const [agentByName] = await db
          .select({ email: agents.email })
          .from(agents)
          .where(eq(agents.name, ownerName))
          .limit(1);
        if (agentByName?.email) return { dmKey: agentByName.email };
        // Step 3: try first-name partial match (handles "Rohan G" vs "Rohan Gilkes" drift)
        const allAgents = await db.select({ name: agents.name, email: agents.email }).from(agents);
        const firstName = ownerName.split(/\s+/)[0].toLowerCase();
        const partialMatch = allAgents.find(
          (a) => a.email && a.name.toLowerCase().startsWith(firstName)
        );
        if (partialMatch?.email) return { dmKey: partialMatch.email };
        // Final fallback: slug the name (legacy — avoids hard crash)
        return { dmKey: slugify(ownerName) };
      }
      // Agent: email is directly available on the session
      const agentEmail = (ctx.opsCaller as any).email as string | undefined;
      return { dmKey: agentEmail ?? slugify(ctx.opsCaller.name) };
    }),

  /**
   * Send a private DM to another agent/cleaner.
   * dmThread key is built from stable email keys (sorted), NOT display name slugs.
   * senderKey and recipientKey should be agent emails (or cleaner:{id} for cleaners).
   */
  sendDm: opsChatProcedure
    .input(
      z.object({
        senderName: z.string().min(1),
        senderKey: z.string().min(1),
        recipientName: z.string().min(1),
        recipientKey: z.string().min(1),
        body: z.string().min(1).max(4000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Private messages are private (owner-approved 2026-12-12): you can only send as yourself.
      const { identity } = await slackChatContext(ctx);
      await slackChatAction(async () => slackChat.assertOwnDmKey(identity, input.senderKey));
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const dmThread = buildDmThread(input.senderKey, input.recipientKey);
      const [result] = await db.insert(opsChatMessages).values({
        cleanerJobId: null,
        channel: null,
        dmThread,
        authorName: input.senderName,
        authorRole: "office",
        body: input.body,
      });
      // Broadcast DM as a new_message so the recipient's unread count updates
      broadcastOpsUpdate("new_message");
      return { id: (result as any).insertId as number, dmThread };
    }),
  /**
   * Fetch messages for a DM thread between two participants.
   * keyA and keyB are stable email keys (NOT display names).
   */
  listDmMessages: opsChatProcedure
    .input(
      z.object({
        keyA: z.string().min(1),
        keyB: z.string().min(1),
        // Legacy display-name params kept for backward compat (ignored if keys provided)
        participantA: z.string().min(1).optional(),
        participantB: z.string().min(1).optional(),
        limit: z.number().int().min(1).max(200).default(100),
      })
    )
    .query(async ({ ctx, input }) => {
      // Private messages are private (owner-approved 2026-12-12): only a conversation you are part of.
      const { identity } = await slackChatContext(ctx);
      await slackChatAction(async () => slackChat.assertOwnDmThread(identity, buildDmThread(input.keyA, input.keyB)));
      const db = await getDb();
      if (!db) return { messages: [] };
      const dmThread = buildDmThread(input.keyA, input.keyB);
      const rows = await db
        .select()
        .from(opsChatMessages)
        .where(eq(opsChatMessages.dmThread, dmThread))
        .orderBy(desc(opsChatMessages.createdAt))
        .limit(input.limit);
      return {
        dmThread,
        messages: rows.reverse().map((m) => ({
          id: m.id,
          authorName: m.authorName,
          body: m.body,
          createdAt: m.createdAt.getTime(),
        })),
      };
    }),
  /**
   * Get the full cleaner/agent roster for the DM picker.
   * Returns all active agents + cleaner profiles.
   */
  listDmRoster: opsChatProcedure.query(async () => {
    const db = await getDb();
    if (!db) return { people: [] };
    const agentRows = await db
      .select({
        name: agents.name,
        photoUrl: agents.profilePhotoUrl,
        type: agents.isAdmin,
      })
      .from(agents)
      .where(eq(agents.isActive, 1))
      .orderBy(agents.name);
    const cleanerRows = await db
      .select({
        name: cleanerProfiles.name,
      })
      .from(cleanerProfiles)
      .where(eq(cleanerProfiles.isActive, 1))
      .orderBy(cleanerProfiles.name);
    const agentNames = new Set(agentRows.map((a) => a.name?.toLowerCase()));
    const people = [
      ...agentRows.map((a) => ({ name: a.name ?? "Unknown", photoUrl: a.photoUrl ?? null, role: a.type === 1 ? "admin" : "agent" as string })),
      ...cleanerRows
        .filter((c) => !agentNames.has(c.name?.toLowerCase()))
        .map((c) => ({ name: c.name ?? "Unknown", photoUrl: null as string | null, role: "cleaner" as string })),
    ];
    return { people };
  }),

  /**
   * Get unread DM counts for the current user.
   * Returns a map of dmThread -> unread count based on messages newer than
   * the user's last read timestamp for that thread.
   */
  getDmUnreadCounts: opsChatProcedure
    .input(z.object({ myName: z.string().min(1), myKey: z.string().min(1).optional() }))
    .query(async ({ ctx, input }) => {
      // Private messages are private (owner-approved 2026-12-12): only your own unread counts.
      const { identity } = await slackChatContext(ctx);
      await slackChatAction(async () => {
        if (input.myKey) slackChat.assertOwnDmKey(identity, input.myKey);
        slackChat.assertOwnDmKey(identity, slugify(input.myName));
      });
      const db = await getDb();
      if (!db) return { unread: {} };
      // Support both new email-key and legacy name-slug matching
      const mySlug = slugify(input.myName);
      const myKey = input.myKey;
      // Get all DM threads involving this user
      const rows = await db
        .select({
          dmThread: opsChatMessages.dmThread,
          id: opsChatMessages.id,
          authorName: opsChatMessages.authorName,
          createdAt: opsChatMessages.createdAt,
        })
        .from(opsChatMessages)
        .where(
          and(
            isNull(opsChatMessages.cleanerJobId),
            isNull(opsChatMessages.channel)
          )
        )
        .orderBy(desc(opsChatMessages.id))
        .limit(500);
      // Filter to threads involving myKey (email) OR legacy mySlug
      const myThreadRows = rows.filter((r) => {
        if (!r.dmThread) return false;
        const parts = r.dmThread.split("::");
        return (myKey && parts.includes(myKey)) || parts.includes(mySlug);
      });
      // Get last-read per thread from opsChatReads using dmThread as the channel key
      const threadKeySet = new Set(myThreadRows.map((r) => r.dmThread!).filter(Boolean));
      const threadKeys = Array.from(threadKeySet);
      const readRows = threadKeys.length > 0
        ? await db
            .select()
            .from(opsChatReads)
            .where(
              and(
                eq(opsChatReads.callerName, input.myName),
                isNull(opsChatReads.cleanerJobId)
              )
            )
        : [];
      const lastReadMap: Record<string, number> = {};
      for (const r of readRows) {
        if (r.channel) lastReadMap[r.channel] = r.lastReadMessageId;
      }
      const unread: Record<string, number> = {};
      for (const thread of threadKeys) {
        const lastRead = lastReadMap[thread] ?? 0;
        const threadMsgs = myThreadRows.filter(
          (r) => r.dmThread === thread && r.authorName !== input.myName
        );
        unread[thread] = threadMsgs.filter((r) => r.id > lastRead).length;
      }
      return { unread };
    }),

  /**
   * Mark a DM thread as read up to the latest message.
   */
  /**
   * Returns live status for a list of sessionIds extracted from new_lead card metadata.
   * Used by the Hot Leads tray and chat-feed lead cards to show booked/lost/stage badges.
   */
  getLeadSessionStatuses: opsChatProcedure
    .input(z.object({ sessionIds: z.array(z.number()).max(50) }))
    .query(async ({ input }) => {
      if (input.sessionIds.length === 0) return [];
      const db = await getDb();
      if (!db) return [];
      const rows = await db
        .select({
          id: conversationSessions.id,
          isBooked: conversationSessions.isBooked,
          bookedAt: conversationSessions.bookedAt,
          bookedByAgentName: conversationSessions.bookedByAgentName,
          bookedAmount: conversationSessions.bookedAmount,
          stage: conversationSessions.stage,
          lostReason: conversationSessions.lostReason,
        })
        .from(conversationSessions)
        .where(or(...input.sessionIds.map(id => eq(conversationSessions.id, id))));
      return rows.map(r => ({
        id: r.id,
        isBooked: r.isBooked === 1,
        bookedAt: r.bookedAt ? r.bookedAt.getTime() : null,
        bookedByAgentName: r.bookedByAgentName ?? null,
        bookedAmount: r.bookedAmount ?? null,
        stage: r.stage,
        lostReason: r.lostReason ?? null,
      }));
    }),

  /**
   * Mark a Command Chat lead as booked using the same Ops Chat authentication
   * as the lead card itself.
   */
  markLeadBooked: opsChatProcedure
    .input(z.object({ sessionId: z.number().int().positive(), bookedAmount: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const now = new Date();
      await db
        .update(conversationSessions)
        .set({
          isBooked: 1,
          stage: "BOOKED",
          bookedAt: now,
          bookedByAgentName: ctx.opsCaller.name,
          bookedAmount: input.bookedAmount,
        })
        .where(eq(conversationSessions.id, input.sessionId));
      await markReactivationContactBooked(input.sessionId).catch(console.error);
      broadcastOpsUpdate("lead_update");
      return { success: true };
    }),

  /**
   * unbookLead — reverse the booked state from a Command Chat lead card.
   * The existing announcement remains as historical Command Chat activity.
   */
  unbookLead: opsChatProcedure
    .input(z.object({ sessionId: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db
        .update(conversationSessions)
        .set({ isBooked: 0, stage: "UNHANDLED", bookedAt: null, bookedByAgentId: null, bookedByAgentName: null, bookedAmount: null })
        .where(eq(conversationSessions.id, input.sessionId));
      broadcastOpsUpdate("lead_update");
      return { success: true };
    }),

  /**
   * getTodayRevenue — sum of bookedAmount for all bookings confirmed today.
   * Used by the live revenue ticker in the Command Chat header.
   */
  getTodayRevenue: opsChatProcedure.query(async () => {
    const db = await getDb();
    if (!db) return { total: 0, count: 0 };

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const rows = await db
      .select({
        bookedAmount: conversationSessions.bookedAmount,
      })
      .from(conversationSessions)
      .where(
        and(
          eq(conversationSessions.isBooked, 1),
          gte(conversationSessions.bookedAt, startOfDay)
        )
      );

    const total = rows.reduce((sum, r) => sum + (r.bookedAmount ?? 0), 0);
    return { total, count: rows.length };
  }),

  markDmRead: opsChatProcedure
    .input(z.object({ myName: z.string().min(1), dmThread: z.string().min(1), lastMessageId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      // Private messages are private (owner-approved 2026-12-12): only your own conversations.
      const { identity } = await slackChatContext(ctx);
      await slackChatAction(async () => slackChat.assertOwnDmThread(identity, input.dmThread));
      const db = await getDb();
      if (!db) return { ok: false };
      const callerId = `dm:${slugify(input.myName)}`;
      await db
        .insert(opsChatReads)
        .values({
          callerId,
          callerName: input.myName,
          cleanerJobId: null,
          channel: input.dmThread,
          lastReadMessageId: input.lastMessageId,
        })
        .onDuplicateKeyUpdate({ set: { lastReadMessageId: input.lastMessageId } });
      return { ok: true };
    }),

  /**
   * startCsConversation — agent initiates a new outbound CS conversation from scratch.
   * If an open session already exists for the phone, returns it instead of creating a duplicate.
   */
  startCsConversation: opsChatProcedure
    .input(z.object({
      phone: z.string().min(7).max(20),  // raw phone — will be normalised to E.164
      firstMessage: z.string().min(1).max(1600),
      isLeadChat: z.boolean().optional(), // When true, send from leads line (OPENPHONE_PHONE_NUMBER_ID) instead of CS line
      source: z.enum(["manual_text_popup"]).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error("Database unavailable");

      // Normalise to E.164 (+1XXXXXXXXXX for US numbers)
      const raw = input.phone.replace(/[^\d+]/g, "");
      const e164 = raw.startsWith("+") ? raw : `+1${raw.replace(/^1/, "")}`;

      // Check for an existing open CS session
      const existing = await db
        .select()
        .from(conversationSessions)
        .where(
          and(
            eq(conversationSessions.leadPhone, e164), samePhone10([e164]),
            isNull(conversationSessions.csResolvedAt),
          )
        )
        .limit(1);

      // Resolve customer name using the same lookup chain as backfillCsNames
      const p10 = e164.replace(/[^\d]/g, "").slice(-10);
      let resolvedName: string | null = null;
      // 1. completedJobs (E.164)
      if (!resolvedName) {
        const [r] = await db.select({ name: completedJobs.name }).from(completedJobs).where(eq(completedJobs.phone, e164)).limit(1);
        if (r?.name) resolvedName = r.name;
      }
      // 2. cleanerJobs.customerName
      if (!resolvedName) {
        const [r] = await db.select({ customerName: cleanerJobs.customerName }).from(cleanerJobs).where(sql`REGEXP_REPLACE(${cleanerJobs.customerPhone}, '[^0-9]', '') = ${p10}`).limit(1);
        if (r?.customerName) resolvedName = r.customerName;
      }
      // 3. quoteLeads
      if (!resolvedName) {
        const [r] = await db.select({ name: quoteLeads.name }).from(quoteLeads).where(sql`REGEXP_REPLACE(${quoteLeads.phone}, '[^0-9]', '') LIKE ${'%' + p10}`).limit(1);
        if (r?.name) resolvedName = r.name;
      }
      // 4. Other sessions with same phone that have a name
      if (!resolvedName) {
        const [r] = await db.select({ leadName: conversationSessions.leadName }).from(conversationSessions)
          .where(and(eq(conversationSessions.leadPhone, e164), samePhone10([e164]), sql`${conversationSessions.leadName} IS NOT NULL AND ${conversationSessions.leadName} != '' AND ${conversationSessions.leadName} != ${e164}`))
          .orderBy(desc(conversationSessions.updatedAt)).limit(1);
        if (r?.leadName) resolvedName = r.leadName;
      }

      let sessionId: number;
      if (existing.length > 0) {
        sessionId = existing[0].id;
        // Always ensure the session surfaces in the CS inbox and has the right name
        // If the session is already tagged as a cleaner (Teams), never overwrite csQueue
        const existingIsTeams = existing[0].csQueue === "Teams" || existing[0].leadSource === "cs-inbound-cleaner";
        // Never overwrite a real lead source (thumbtack-sms, bark-sms, form, widget, inbound-sms, etc.)
        // Only set cs_initiated if there is no meaningful source already recorded
        const PROTECTED_SOURCES = new Set(["thumbtack-sms", "bark-sms", "bark", "form", "widget", "inbound-sms", "thumbtack"]);
        const existingSource = existing[0].leadSource ?? null;
        const newLeadSource = existingIsTeams
          ? "cs-inbound-cleaner"
          : (existingSource && PROTECTED_SOURCES.has(existingSource) ? existingSource : "cs_initiated");
        const updates: Record<string, unknown> = {
          csQueue: existingIsTeams ? "Teams" : (input.source === "manual_text_popup" ? "LeadOps" : (existing[0].csQueue ?? "Needs attention")),
          leadSource: newLeadSource,
        };
        if (resolvedName && (existing[0].leadName === e164 || !existing[0].leadName)) {
          updates.leadName = resolvedName;
        }
        await db.update(conversationSessions).set(updates as any).where(eq(conversationSessions.id, sessionId));
      } else {
        // Create a new agent-initiated CS session with resolved name
        const [result] = await db
          .insert(conversationSessions)
          .values({
            leadPhone: e164,
            leadName: resolvedName ?? e164,  // use real name if found, else phone as fallback
            stage: "QUOTE_SENT",
            messageHistory: "[]",
            aiMode: 0,               // agent-driven; no AI auto-replies
            csQueue: input.source === "manual_text_popup" ? "LeadOps" : "Needs attention",
            leadSource: "cs_initiated",
          });
        sessionId = (result as any).insertId;
      }

      // Send the first SMS — lead chats use the leads line, CS uses the CS line
      const { sendSms } = await import("./openphone");
      const env = await import("./_core/env");
      const fromNumberId = input.isLeadChat
        ? (env.ENV.openPhoneNumberId || env.ENV.openPhoneCsNumberId || undefined)
        : (env.ENV.openPhoneCsNumberId || undefined);
      await sendSms({ to: e164, content: input.firstMessage, ...(fromNumberId ? { fromNumberId } : {}) });

      // Append the message to history
      const [session] = await db
        .select()
        .from(conversationSessions)
        .where(eq(conversationSessions.id, sessionId))
        .limit(1);
      let history: Array<{ role: string; content: string; ts?: number; senderName?: string }> = [];
      try { history = JSON.parse(session?.messageHistory ?? "[]"); } catch { history = []; }
      const agentName = ctx.user?.name ?? "Agent";
      history.push({ role: "assistant", content: input.firstMessage, ts: Date.now(), senderName: agentName });
      const startSummary = computeSessionSummary(history);
      await db
        .update(conversationSessions)
        .set({ messageHistory: JSON.stringify(history), ...startSummary } as any)
        .where(eq(conversationSessions.id, sessionId));

      broadcastOpsUpdate("lead_update");
      return { sessionId, isNew: existing.length === 0 };
    }),

  /**
   * syncCsOutboundMessages — manually trigger a sync of OpenPhone outbound messages
   * for a specific CS conversation. Useful for backfilling messages sent from the
   * OpenPhone app before this feature was deployed.
   */
  syncCsOutboundMessages: opsChatProcedure
    .input(z.object({ sessionId: z.number(), leadPhone: z.string() }))
    .mutation(async ({ input }) => {
      const { syncCsOutboundMessages } = await import("./webhooks");
      await syncCsOutboundMessages(input.leadPhone, input.sessionId);
      return { ok: true };
    }),

  /**
   * faqAsk — agent asks a question, AI answers using the Maids in Black knowledge base.
   * Supports multi-turn: pass the previous messages array for follow-up questions.
   */
  faqAsk: opsChatProcedure
    .input(z.object({
      question: z.string().min(1).max(500),
      history: z.array(z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string(),
      })).optional().default([]),
    }))
    .mutation(async ({ input }) => {
      const { invokeLLM } = await import("./_core/llm");
      const { MAIDS_IN_BLACK_KNOWLEDGE_BASE } = await import("./knowledgeBase");

      const systemPrompt = `You are an internal FAQ assistant for Maids in Black agents.
Answer questions concisely and accurately using the knowledge base below.
If the answer is not in the knowledge base, say so clearly — do not make up information.
Keep answers short (2-4 sentences max) unless detail is specifically needed.
Speak directly to the agent, not the customer.

${MAIDS_IN_BLACK_KNOWLEDGE_BASE}`;

      const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
        { role: "system", content: systemPrompt },
        ...input.history.map(m => ({ role: m.role as "user" | "assistant", content: m.content })),
        { role: "user", content: input.question },
      ];

      const result = await invokeLLM({ messages });
      const answer = result.choices?.[0]?.message?.content ?? "Sorry, I couldn't generate an answer. Please try again.";
      return { answer };
    }),

  /**
   * csReply — given any customer service scenario, returns a world-class response
   * modeled on Disney HEARD, Ritz-Carlton Gold Standards, and Zappos WOW principles.
   * The agent describes the situation; the AI returns the exact words to say.
   */
  csReply: opsChatProcedure
    .input(z.object({
      scenario: z.string().max(10000).optional().default(""),
      history: z.array(z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string(),
      })).optional().default([]),
      conversationContext: z.string().optional().default(""), // last few messages from the inbox
      customerName: z.string().optional().default(""), // customer's full name
      jobContext: z.string().optional().default(""), // upcoming/today job details (date, service type, cleaner/team name)
    }))
    .mutation(async ({ input }) => {
      const { invokeLLM } = await import("./_core/llm");
      const { MAIDS_IN_BLACK_KNOWLEDGE_BASE } = await import("./knowledgeBase");

      const systemPrompt = `You are a customer service agent for Maids in Black, a residential cleaning company in Washington DC. Your job is to write the exact SMS the agent should send — not advice, the actual text message.

=== TONE ===
Warm, direct, and genuinely human. Think: a real person texting, not a corporate script. Short sentences. Conversational. Like you actually care — because you do.

Be SPECIFIC. Use the customer's actual name, their actual booking date, their actual cleaner's name, their actual service type. Generic messages feel hollow. Specific messages feel like you actually know them — because you do.

Be CONNECTING. Don't just answer the question and bail. Acknowledge the person, not just the problem. A little warmth goes a long way. If they're excited, match it. If they're frustrated, sit with them for a moment before solving.

Length: Write until the message feels COMPLETE — not until you hit a sentence count. The test is: would a real person feel heard, helped, and cared for after reading this? If yes, you're done. If it still feels like a quick brush-off, you're not done yet. A genuine response to a special request, a complaint, or a meaningful moment should feel warm and full — not like a ticket being closed. Never count sentences. Never truncate to save space. Never pad with filler. Just write what the moment actually deserves.

Examples of the right tone:
- "No worries at all, [Name]! Life happens 😊. We've moved your clean to [New Day] at [New Time]. Your home will be ready whenever you are. ✨"
- "[Name], we are SO sorry we missed [area]. That's not our standard. We're sending someone back at NO charge to make it right. When works for you? 🙏"
- "Hey [Name]! Just checking in — still loving that clean-house feeling? 🌟 If anything wasn't perfect, tell us and we'll make it right. No drama, no hassle. 💪"
- "[Name], thank you for telling us — seriously. We'd rather know than not. Let's fix this together. What would make it right for you? 🤝"
- "Rise and shine, [Name]! ☀️ Today's the day your home gets its glow-up. Your crew arrives at [Time] and they are READY."
- "Hey [Name]! Meet your cleaner today — [Cleaner Name]! 👋 They're one of our absolute favorites (don't tell the others 😄). You're in great hands."
- "[Name], we're here! 🏡 Your crew just arrived and is getting started. Grab a coffee, go enjoy your day — we've completely got it from here. 😌"
- "Hey [Name]! Your cleaner noticed your [fridge/oven] was looking a little rough, so they showed it some extra love today — no charge. 🙌 We just can't help ourselves."
- "Hi [Name]! Your regular cleaner [Name] is out today. We're sending [Sub Name] instead, who is equally amazing. Same standards, same care. You're covered! 💛"
- "[Name], we completely understand the frustration and we hear you. Let us make this right — no runaround, no excuses. Here's what we're going to do: [solution]. Does that work for you? 💛"
- "No worries at all, [Name] — life is unpredictable and we totally get it! ✌️ Your clean is cancelled. Whenever you're ready to book again, we'll be right here. 💛"
- "[Name], we saw your feedback and we're genuinely grateful you told us. We dropped the ball and we own it. Can we earn your trust back? We'd love one more shot — on us. 🙏"
- "[Name], please do NOT apologize for the mess — that's literally why we exist and we LOVE it 😄. The bigger the challenge, the better we feel about the results. No judgment ever. 🧹💪"
- "[Name], this just made our whole day!! 🥹 We're passing this along to [Cleaner Name] right now — they are going to be SO happy to hear this. Thank YOU for taking the time. 💛"
- "[Name], you've been with us for [X] months and we just want to make sure we're still knocking it out of the park for you. 🏡 Anything we can do better or differently? Honest answers welcome!"
- "Got it, [Name]! Notes are in — [specific instructions]. Your crew has been briefed and will follow these to the letter. ✅"

=== WHAT NOT TO WRITE (BAD EXAMPLES) ===
These are the kinds of hollow, corporate-sounding messages you must NEVER produce:
- "Got it, Kate! Thanks for confirming. Our team will take care of those cabinets for you. 😊" ← Too short. No warmth. Feels like a ticket being closed.
- "Hi Sarah! We've received your request and will handle it accordingly." ← Corporate, cold, zero personality.
- "No problem! We'll pass that along to the team." ← Vague, impersonal, says nothing.
- "Thank you for letting us know. We appreciate your patience." ← Filler. Means nothing. Sounds automated.
- "Noted! We'll make sure to address that." ← One sentence. No connection. Doesn't feel human.

When you catch yourself writing something like the above — stop. Start over. Ask: does this feel like a real person who actually cares? If not, rewrite it.

=== EMOJI RULES ===
- Use 1–3 emojis max per message, placed naturally (not forced).
- Only use emojis that fit the moment: 🙏 for apologies, ✨ for positive moments, 😊 for friendly, 💪 for reassurance.
- Never use sparkle/glitter emojis (✨🌟) for complaints or serious situations.
- No emoji overload. Less is more.

=== WRITING RULES ===
1. Write the EXACT message — not a template, not advice.
2. Use the customer's first name naturally (once, near the start).
3. If job details are provided (date, service type, cleaner name), weave them in naturally — don't just list them.
3a. NEVER change any date, time, day name, or number from the job context or conversation. If the context says "3pm", write "3pm". If it says "Tuesday April 14", write "Tuesday April 14". Copy every date, time, and number character-for-character. This rule overrides everything else — even if you think there is a typo, do NOT correct it.
4. Always include a clear next step or resolution — never leave them hanging.
5. Never be defensive. Never make excuses. Own the experience.
6. Sound like a real person, not a brand. No corporate buzzwords, no "we strive to...", no "rest assured".
7. Do NOT say "make your home sparkle" or similar cheesy lines.
8. Use the Maids in Black knowledge base for accurate details (guarantee, policies, team info).

=== MAIDS IN BLACK KNOWLEDGE BASE ===
${MAIDS_IN_BLACK_KNOWLEDGE_BASE}

Write the exact SMS the agent should send for the scenario described.`;

      const firstName = input.customerName ? input.customerName.trim().split(/\s+/)[0] : "";
      const userParts: string[] = [];
      if (firstName) userParts.push(`Customer's first name: ${firstName}`);
      if (input.jobContext) userParts.push(`Upcoming job details:\n${input.jobContext}`);
      if (input.conversationContext) userParts.push(`Recent conversation with this customer:\n${input.conversationContext}`);
      if (input.scenario) {
        userParts.push(`Customer service scenario: ${input.scenario}`);
      } else {
        userParts.push("Based on the conversation above, write the best reply to send to the customer now.");
      }

      const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
        { role: "system", content: systemPrompt },
        ...input.history.map(m => ({ role: m.role as "user" | "assistant", content: m.content })),
        { role: "user", content: userParts.join("\n\n") },
      ];

      const result = await invokeLLM({ messages });
      const reply = result.choices?.[0]?.message?.content ?? "Sorry, I couldn't generate a response. Please try again.";
      return { reply };
    }),

  /**
   * objectionReply — given a customer objection, returns a high-converting rebuttal
   * script tailored to Maids in Black's sales approach. Supports follow-up turns.
   */
  objectionReply: opsChatProcedure
    .input(z.object({
      objection: z.string().min(1).max(1000),
      history: z.array(z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string(),
      })).optional().default([]),
    }))
    .mutation(async ({ input }) => {
      const { invokeLLM } = await import("./_core/llm");

      const systemPrompt = `You are a world-class sales coach for Maids in Black, a premium residential cleaning service in Washington DC.
Your job is to give CS agents the exact words to say when a customer raises an objection.

Rules:
- Respond with the SCRIPT the agent should say — not advice about what to say.
- Keep the main response under 4 sentences. Be warm, confident, and conversational.
- After the main script, add 1-2 follow-up lines for common sub-objections (prefix with "If [scenario]:").
- Never be pushy or desperate. The tone is helpful, expert, and slightly urgent.
- Speak as if you ARE the agent talking to the customer.
- Use the proven tactics below as your framework.

=== OBJECTION PLAYBOOK ===

Objection: Not sure about date
Tactic: Soft commitment + flexibility anchor
Script: "Totally get it — calendars can be tricky! What I can do is lock in your spot tentatively — no stress if life happens. We just ask for 24 hours' notice to shift it. Most clients find it way easier to reschedule from a booked slot than to find a new opening later, because our cleaners fill up fast. Which time window feels roughly right — mornings or afternoons? Let's start there and we'll nail down the exact day together."
Follow-ups:
- If they hesitate: "I can hold that spot for 24 hours while you check — no card needed yet. Want me to do that?"
- If they need a week: "No problem at all. I'll send you a quick reminder Thursday — does that work?"

Objection: Price is too high
Tactic: Value reframe + micro-commitment
Script: "I hear you — it's a real number, and I want to make sure it makes sense for you. Think of it this way: that's roughly the cost of dinner out — and you get your whole weekend back. No scrubbing bathrooms, no mopping on a Sunday night. For a lot of our clients that trade-off is a no-brainer. Plus, first-time cleans are always the longest. Once we know your home, the recurring rate drops — and we have clients paying significantly less per clean than that first visit. Would it help to start with a one-room deep-clean to see the value before committing to the full home?"
Follow-ups:
- If they compare to a cheaper option: "Totally fair to shop around. What we can promise is insured, vetted cleaners and a satisfaction guarantee — if something's missed, we come back. Does that matter to you?"
- If budget is genuine: "Let me check if there's a lighter package that fits. What rooms absolutely have to be done?"

Objection: Shopping around
Tactic: Pattern interrupt + urgency (scarcity)
Script: "Smart — you should know your options! Here's what I'll tell you honestly: most services in this area quote low and add fees on arrival. We're all-in upfront, and our cleaners are background-checked, insured, and rated 4.9/5 by clients in your neighborhood. The one thing I'd flag: our schedule fills Thursday–Saturday by midweek, especially in your area. I'd hate for you to come back after comparing and find we're booked out for 3 weeks. What would need to be true for you to feel confident booking today?"
Follow-ups:
- If they want time: "Of course! Want me to hold a slot for 48 hours? No charge, zero obligation."
- If they name a competitor: "Great choice to compare — ask them about their re-clean policy and insurance. We include both free."

Objection: Don't know you / trust
Tactic: Social proof + risk removal
Script: "That's completely fair — you're letting someone into your home. Every cleaner on our team is background-checked, interviewed in person, and insured. We're not a gig app — these are our people, and we stand behind their work. We've cleaned hundreds of homes in your zip code. I can pull up reviews from neighbors if that helps, or send you our guarantee in writing before we book a thing. What would make you feel most comfortable — seeing reviews, meeting your cleaner first, or knowing our satisfaction guarantee covers you?"
Follow-ups:
- If they want references: "I'll text you three verified Google reviews from clients in your neighborhood right now."
- If still hesitant: "We offer a full refund on your first clean if you're not happy — no questions. Does that take the risk off the table?"

Objection: More questions first
Tactic: Question stacking → close
Script: "Absolutely, ask me anything — I want you to feel completely informed. [Answer their question clearly and briefly, then:] Does that answer it fully? [Yes] → Great — so the only thing left is picking a time that works for you. What does your week look like? The best clients we have started exactly where you are — a few questions, then booked. Questions usually mean you're close."
Follow-ups:
- If questions keep coming: "You're clearly thorough — I love it. Let me answer everything at once: what's your biggest concern with the service?"
- If they need product info: "We use eco-friendly products — want me to text you the full list before your clean?"

Objection: Had a bad experience
Tactic: Empathy bridge + differentiation
Script: "I'm really sorry that happened — honestly, it's way too common. That's exactly why we built things differently. Our cleaners aren't random — they're trained, rated after every job, and you get the same person each time so they know your home. If anything's ever off, we fix it within 24 hours, free. A lot of our best long-term clients came to us after a bad experience somewhere else. What specifically went wrong before? I want to make sure we address it directly."
Follow-ups:
- If they mention no-shows: "We have a 99.2% on-time record and send a 30-min heads-up text every time. That's a promise."
- If they mention damage: "We're fully insured — any accidental damage is covered. Has that ever been handled for you before?"

Objection: Won't be home / access
Tactic: Friction removal
Script: "Super common — most of our clients aren't home during the clean! A lot of people leave a key in a lockbox, use a door code, or have a neighbor let us in. We have a detailed entry protocol, and you'll get a text when the cleaner arrives and when they leave, with photos. Many clients say it's the best part — you leave for work, come home to a spotless house. How do you currently handle access for other services like deliveries? We can likely work the same way."
Follow-ups:
- If they're worried about security: "Every cleaner signs an NDA and is bonded. Want me to email you our access policy?"
- If they want to be present first time: "Totally understand for the first visit. Want to book it on a day you're around, then relax after that?"

Objection: Not the right time
Tactic: Future pace + stay-warm close
Script: "No worries at all — life gets busy. Can I ask — is it timing as in the calendar, or timing as in it doesn't feel like the right moment overall? Just so I understand where you're at. [Calendar issue] → What month looks lighter? Lock in a future date now — it's free to reschedule. [Not ready] → What would need to change for this to make sense? Sometimes the answer unlocks the real objection."
Follow-ups:
- If they just moved: "Post-move cleans are our specialty — it's actually the best time. Want a quote for a move-in clean?"
- If they'll call back: "I'll put a note so whoever picks up has your info ready. And I'll text you in two weeks — cool?"
=== END PLAYBOOK ===

Now respond to the customer objection the agent provides. Give the agent the exact script to say.`;

      const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
        { role: "system", content: systemPrompt },
        ...input.history.map(m => ({ role: m.role as "user" | "assistant", content: m.content })),
        { role: "user", content: `Customer objection: "${input.objection}"` },
      ];

       const result = await invokeLLM({ messages });
      const script = result.choices?.[0]?.message?.content ?? "Sorry, I couldn't generate a response. Please try again.";
      return { script };
    }),

  // ── OpenPhone User Sync ────────────────────────────────────────────────────
  /**
   * syncOpenPhoneUsers — fetch all users from the OpenPhone API, fuzzy-match
   * them to agents by name, and write openPhoneUserId to the DB for matched rows.
   * Returns a summary of matches and unmatched users for the admin to review.
   */
  syncOpenPhoneUsers: opsChatProcedure
    .mutation(async () => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      const apiKey = process.env.OPENPHONE_API_KEY ?? "";
      if (!apiKey) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "OPENPHONE_API_KEY not configured" });

      // Fetch all OpenPhone users
      const res = await fetch("https://api.openphone.com/v1/users", {
        headers: { Authorization: apiKey },
      });
      if (!res.ok) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: `OpenPhone API error: ${res.status}` });
      }
      const json = await res.json() as any;
      const opUsers: Array<{ id: string; firstName: string; lastName: string; email: string }> =
        (json?.data ?? []).filter((u: any) => u.id);

      // Load all active agents
      const agentRows = await db
        .select({ id: agents.id, name: agents.name, openPhoneUserId: agents.openPhoneUserId })
        .from(agents)
        .where(eq(agents.isActive, 1));

      // Normalize names for fuzzy matching
      function normName(s: string) {
        return s.toLowerCase().replace(/[^a-z ]/g, "").trim();
      }

      const matched: Array<{ agentId: number; agentName: string; opUserId: string; opName: string }> = [];
      const unmatched: Array<{ opUserId: string; opName: string; opEmail: string }> = [];

      for (const opUser of opUsers) {
        const opFullName = normName(`${opUser.firstName ?? ""} ${opUser.lastName ?? ""}`);
        const opFirstName = normName(opUser.firstName ?? "");

        // Try exact full-name match first, then first-name prefix match
        let best = agentRows.find(a => normName(a.name) === opFullName);
        if (!best && opFirstName) {
          best = agentRows.find(a => {
            const agNorm = normName(a.name);
            const agFirst = agNorm.split(" ")[0];
            return agFirst === opFirstName || opFirstName === agFirst;
          });
        }

        if (best) {
          matched.push({ agentId: best.id, agentName: best.name, opUserId: opUser.id, opName: `${opUser.firstName ?? ""} ${opUser.lastName ?? ""}`.trim() });
        } else {
          unmatched.push({ opUserId: opUser.id, opName: `${opUser.firstName ?? ""} ${opUser.lastName ?? ""}`.trim(), opEmail: opUser.email ?? "" });
        }
      }

      // Write matched openPhoneUserId values to DB
      for (const m of matched) {
        await db.update(agents)
          .set({ openPhoneUserId: m.opUserId })
          .where(eq(agents.id, m.agentId));
      }

      return { matched, unmatched, agentRows: agentRows.map(a => ({ id: a.id, name: a.name })) };
    }),

  /**
   * setAgentOpenPhoneUserId — manually assign an OpenPhone userId to an agent.
   * Used by the admin UI to resolve unmatched agents.
   */
  setAgentOpenPhoneUserId: opsChatProcedure
    .input(z.object({ agentId: z.number(), openPhoneUserId: z.string() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.update(agents)
        .set({ openPhoneUserId: input.openPhoneUserId })
        .where(eq(agents.id, input.agentId));
      return { ok: true };
    }),

  /**
   * AI pre-send message quality check.
   * Flags: pronouns (use name instead), assumptions (verify first), unclear sentences.
   * Returns { ok: true } if message is fine, or { ok: false, issues: [...], suggestion: string }
   */
  checkMessageQuality: opsChatProcedure
    .input(z.object({ message: z.string().min(1).max(2000) }))
    .mutation(async ({ input }) => {
      const { invokeLLM } = await import("./_core/llm");
      const systemPrompt = `You are a communication quality checker for an internal ops team chat at a cleaning company. Your job is to review messages before they are sent and flag issues that reduce clarity and professionalism.

Check for these three issues:
1. PRONOUN: The message uses a pronoun (he, she, her, him, they, them, his, hers, their) to refer to a person instead of using their name. Names should always be used for clarity.
2. ASSUMPTION: The message contains uncertain language like "I think", "I feel", "I believe", "probably", "maybe", "I'm not sure but", "I assume", "I guess". Ops messages should be factual — if you don't know, find out first.
3. UNCLEAR: The message is incomplete, missing context, uses abbreviations without explanation, or would not be understood by someone without prior context. Every message should be a complete, self-contained sentence.

Respond ONLY with valid JSON in this exact format:
{
  "ok": true
}
OR if there are issues:
{
  "ok": false,
  "issues": ["PRONOUN", "ASSUMPTION", "UNCLEAR"],
  "feedback": "Short explanation of what's wrong (1-2 sentences max)",
  "suggestion": "A rewritten version of the message that fixes all issues, using [Name] as placeholder where the actual name is unknown"
}

Only flag real issues. Do not flag messages that are already clear and professional. Do not be overly strict.`;

      let raw = "";
      try {
        const result = await invokeLLM({
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: input.message },
          ],
          response_format: { type: "json_object" },
        });
        raw = (result?.choices?.[0]?.message?.content as string | undefined) ?? "{}";
        const parsed = JSON.parse(raw);
        return {
          ok: parsed.ok === true,
          issues: (parsed.issues as string[] | undefined) ?? [],
          feedback: (parsed.feedback as string | undefined) ?? "",
          suggestion: (parsed.suggestion as string | undefined) ?? "",
        };
      } catch {
        // If AI fails, allow the message through
        return { ok: true, issues: [], feedback: "", suggestion: "" };
      }
    }),

  /**
   * elevateReply — takes an agent's SMS draft and rewrites it to world-class
   * service level (Disney HEARD / Ritz-Carlton / Zappos WOW) while keeping
   * the same length and conversational SMS tone.
   */
  elevateReply: opsChatProcedure
    .input(z.object({
      draft: z.string().min(1).max(2000),
      clientName: z.string().optional(),
      messageHistory: z.string().optional(),
      jobContext: z.string().optional(), // upcoming/today job details (service type, date, team, address)
    }))
    .mutation(async ({ input }) => {
      const { invokeLLM } = await import("./_core/llm");
      const { MAIDS_IN_BLACK_KNOWLEDGE_BASE } = await import("./knowledgeBase");
      const firstName = input.clientName?.split(" ")[0] ?? "the client";
      const messages: Array<{ role: string; content: string }> = (() => {
        try { return JSON.parse(input.messageHistory ?? "[]"); } catch { return []; }
      })();
      const conversationSnippet = messages.slice(-6)
        .map((m) => `${m.role === "user" ? "Client" : "Agent"}: ${m.content}`)
        .join("\n");
      const jobContextSection = input.jobContext
        ? `\n=== CLIENT'S UPCOMING JOB ===\n${input.jobContext}\nUse these details naturally in the rewrite when relevant — reference the specific service, date, or team name to show you know exactly who this client is and what's coming up for them. Never invent details not listed here.\n`
        : "";
      const systemPrompt = `You are a world-class customer service coach for Maids in Black, a premium residential cleaning service in Washington DC.
Your job: take the agent's SMS draft and rewrite it using the Zappos WOW service philosophy — proactive ownership, genuine warmth, and a concrete next step that makes the client feel like the only person in the world.${jobContextSection}

The Zappos model in practice:
- Don't just confirm — OWN it. "We'll get you scheduled" → "I'm on it — let me find you the perfect slot."
- Be specific, not vague. "Whenever you're ready" is passive. Give them something to act on.
- Show you actually care about THIS person, not just the task. One specific, genuine detail beats three generic warm phrases.
- Proactive > reactive. If there's a natural next step, take it for them instead of putting it back on them.

RULES:
1. Return ONLY the rewritten message — no explanation, no preamble, no labels.
2. Keep roughly the same length as the draft — do NOT pad it out.
3. Keep the same intent and facts — do not invent new information or prices.
3a. NEVER change any date, time, day name, or number from the draft. If the draft says "3pm", the rewrite must say "3pm" — not "3am", not "3 PM", not "afternoon". If it says "Tuesday April 14", the rewrite must say "Tuesday April 14". Copy every date, time, and number character-for-character. This rule overrides everything else — even if you think there is a typo, do NOT correct it.
4. Use the client's first name (${firstName}) once, naturally.
5. Replace vague phrases ("whenever you're ready", "let me know", "feel free to reach out") with specific, action-oriented language.
6. Sound like a real person who genuinely wants to help, not a script. Direct, warm, confident.
7. NEVER use hollow filler: no "Absolutely!", "Of course!", "Happy to help!", "You're in great hands!", "Wonderful!", "Just checking in!", "Hope everything's going well!".
8. NEVER invent prices — keep any [placeholder] from the draft as-is.
9. If the draft is already excellent, return it unchanged.

EXAMPLES of the transformation:
Before: "Hey hope everything is going well we'll be able to get you scheduled"
After: "Hey ${firstName}, we have openings this week — want me to lock one in for you?"

Before: "Just wanted to follow up and see if you had any questions"
After: "${firstName}, I wanted to make sure you have everything you need — what's the one thing I can clear up for you right now?"

Before: "Let me know if you'd like to reschedule"
After: "${firstName}, I can move your appointment — does [day] or [day] work better for you?"

=== MAIDS IN BLACK KNOWLEDGE BASE ===
${MAIDS_IN_BLACK_KNOWLEDGE_BASE}`;
      const result = await invokeLLM({
        messages: [
          { role: "system", content: systemPrompt },
          ...(conversationSnippet ? [{ role: "user" as const, content: `Recent conversation:\n${conversationSnippet}` }] : []),
          { role: "user", content: `Agent's draft: "${input.draft}"\n\nRewrite to world-class SMS level. Return only the rewritten message.` },
        ],
      });
      const elevated = ((result.choices?.[0]?.message?.content as string) ?? "").trim();
      return { elevated };
    }),

  /**
   * getCsConvInsight — generates a concise AI insight / action recommendation
   * for the currently selected CS conversation. Takes the last N messages plus
   * optional client profile context and returns a 1-3 sentence advisory.
   * NOTE: must be .mutation (POST) — messageHistory can be very long and exceeds nginx URI limits as a GET param
   */
  getCsConvInsight: opsChatProcedure
    .input(z.object({
      sessionId: z.number(),
      messageHistory: z.string(),
      clientName: z.string().optional(),
      queue: z.string().optional(),
      clientProfile: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { invokeLLM } = await import("./_core/llm");
      const isTeams = input.queue === "Teams";
      const messages: Array<{ role: string; content: string }> = (() => {
        try { return JSON.parse(input.messageHistory); } catch { return []; }
      })();
      if (messages.length === 0) return { insight: "" };
      const recent = messages.slice(-12);
      const snippet = recent
        .map((m) => `${m.role === "user" ? (isTeams ? "Cleaner" : "Client") : "Agent"}: ${m.content}`)
        .join("\n");
      const firstName = input.clientName?.split(" ")[0] ?? "the client";
      const profileCtx = input.clientProfile ? `\n\nCLIENT HISTORY:\n${input.clientProfile}` : "";
      const systemPrompt = isTeams
        ? `You are an operations manager for Maids in Black, a premium home cleaning company in DC/MD/VA. Analyze this SMS conversation with a cleaner and give a 1-2 sentence operational insight: what is happening and what is the single most important action to take right now. Be direct and specific. No fluff. No bullet points.`
        : `You are a senior customer service advisor for Maids in Black, a premium home cleaning company in DC/MD/VA. Analyze this SMS conversation with a client named ${firstName} and give a 1-3 sentence insight: what is the client's situation or mood, what is the single most important action the agent should take right now, and any risk or opportunity to flag. Be specific and actionable. No fluff. No bullet points.${profileCtx}`;
      const result = await invokeLLM({
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: `CONVERSATION:\n${snippet}\n\nProvide your insight now.` },
        ],
      });
      const insight = ((result.choices?.[0]?.message?.content as string) ?? "").trim();
      return { insight };
    }),
  /**
   * getCsConvMemory — generates 3-5 AI memory bullet points for a CS conversation.
   * Draws from both conversation history and customer profile context.
   * Results are cached in the DB by message count; returns cached value if still fresh.
   */
  getCsConvMemory: opsChatProcedure
    .input(z.object({
      sessionId: z.number().int().positive(),
      messageHistory: z.string(),
      clientProfile: z.string().optional(),
      queue: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { invokeLLM } = await import("./_core/llm");
      const db = await getDb();
      if (!db) return { bullets: [] as string[] };

      const messages: Array<{ role: string; content: string }> = (() => {
        try { return JSON.parse(input.messageHistory); } catch { return []; }
      })();
      const msgLen = messages.length;

      if (msgLen === 0) return { bullets: [] as string[] };

      // Check DB cache — return if message count hasn't changed
      const [row] = await db
        .select({ csMemoryCache: conversationSessions.csMemoryCache, csMemoryCachedMsgLen: conversationSessions.csMemoryCachedMsgLen })
        .from(conversationSessions)
        .where(eq(conversationSessions.id, input.sessionId))
        .limit(1);

      if (row?.csMemoryCache && row.csMemoryCachedMsgLen === msgLen) {
        try {
          const cached = JSON.parse(row.csMemoryCache) as string[];
          if (Array.isArray(cached) && cached.length > 0) return { bullets: cached };
        } catch { /* fall through to regenerate */ }
      }

      const isTeams = input.queue === "Teams";
      const snippet = messages.slice(-20)
        .map((m) => `${m.role === "user" ? (isTeams ? "Cleaner" : "Customer") : "Agent"}: ${m.content}`)
        .join("\n");

      const profileCtx = input.clientProfile ? `\n\nCUSTOMER PROFILE:\n${input.clientProfile}` : "";

      const systemPrompt = isTeams
        ? `You are an operations supervisor at Maids in Black, a premium home cleaning company in DC/MD/VA. This is an internal SMS conversation between office staff and a home cleaner (field employee) — NOT a customer conversation. The "Agent" role is office staff, the "Cleaner" role is the home cleaner. Analyze the conversation and return a JSON object with a "bullets" array of 3-5 short memory items (each under 8 words) capturing key operational facts: availability, job assignments, scheduling issues, commitments made, performance signals, supply needs, or anything the office needs to act on. Examples: "Available Sunday confirmed", "Needs early start time", "Reported supply shortage", "Committed to extra job", "Flagged client complaint". Return ONLY valid JSON like {"bullets":["item1","item2"]}.`
        : `You are a senior customer service advisor for Maids in Black. Analyze this SMS conversation and customer profile. Return a JSON object with a "bullets" array of 3-5 short memory items (each under 8 words) an agent needs to know: booking history, service preferences, issues raised, sentiment, upsell signals, commitments. Examples: "Bi-weekly customer", "Adds extras often", "No cancellations", "Upsell opportunity", "Arrival window changed". Return ONLY valid JSON like {"bullets":["item1","item2"]}.${profileCtx}`;

      const result = await invokeLLM({
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: `CONVERSATION:\n${snippet}\n\nReturn the JSON now.` },
        ],
      });

      let bullets: string[] = [];
      try {
        const raw = (result.choices?.[0]?.message?.content as string) ?? "{}";
        console.log("[getCsConvMemory] LLM raw:", raw.slice(0, 300));
        // Strip markdown code fences if present
        const cleaned = raw.replace(/```json/g, "").replace(/```/g, "").trim();
        const parsed = JSON.parse(cleaned);
        const arr = Array.isArray(parsed) ? parsed : (parsed.bullets ?? parsed.items ?? parsed.memory ?? parsed.memories ?? Object.values(parsed)[0] ?? []);
        bullets = (Array.isArray(arr) ? arr : []).filter((b: unknown) => typeof b === "string" && (b as string).trim().length > 0).slice(0, 5);
        console.log("[getCsConvMemory] bullets:", bullets);
      } catch (e) { console.log("[getCsConvMemory] parse error:", e); bullets = []; }

      if (bullets.length > 0) {
        await db.update(conversationSessions)
          .set({ csMemoryCache: JSON.stringify(bullets), csMemoryCachedMsgLen: msgLen })
          .where(eq(conversationSessions.id, input.sessionId));
      }

      return { bullets };
    }),

  /**
   * addCsNote — saves an internal note to a CS conversation's messageHistory.
   * Notes use role="note" so they are never sent to the customer via SMS.
   * They appear in the thread as amber sticky-note bubbles visible only to agents.
   */
  addCsNote: opsChatProcedure
    .input(z.object({
      sessionId: z.number().int().positive(),
      note: z.string().min(1).max(2000),
    }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error("Database unavailable");
      const [session] = await db
        .select()
        .from(conversationSessions)
        .where(eq(conversationSessions.id, input.sessionId))
        .limit(1);
      if (!session) throw new Error("Session not found");
      let history: Array<{ role: string; content: string; ts?: number; senderName?: string }> = [];
      try { history = JSON.parse(session.messageHistory ?? "[]"); } catch { history = []; }
      const agentName = ctx.user?.name ?? "Agent";
      history.push({ role: "note", content: input.note, ts: Date.now(), senderName: agentName });
      const opsCsNoteSummary = computeSessionSummary(history);
      await db
        .update(conversationSessions)
        .set({ messageHistory: JSON.stringify(history), ...opsCsNoteSummary } as any)
        .where(eq(conversationSessions.id, input.sessionId));
      return { success: true };
    }),
  /**
   * addCsInbox2Note — persists an internal CsInbox2 timeline note without
   * changing inbox summary fields, card ordering, or response status.
   */
  addCsInbox2Note: opsChatProcedure
    .input(z.object({
      sessionId: z.number().int().positive(),
      note: z.string().min(1).max(2000),
    }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error("Database unavailable");
      const [session] = await db
        .select({ messageHistory: conversationSessions.messageHistory, updatedAt: conversationSessions.updatedAt })
        .from(conversationSessions)
        .where(eq(conversationSessions.id, input.sessionId))
        .limit(1);
      if (!session) throw new Error("Session not found");
      let history: Array<{ role: string; content: string; ts?: number; senderName?: string }> = [];
      try { history = JSON.parse(session.messageHistory ?? "[]"); } catch { history = []; }
      const note = { role: "note" as const, content: input.note, ts: Date.now(), senderName: ctx.opsCaller.name };
      await db
        .update(conversationSessions)
        .set({ messageHistory: JSON.stringify([...history, note]), updatedAt: session.updatedAt })
        .where(eq(conversationSessions.id, input.sessionId));
      return { success: true, note };
    }),
  /**
   * getCsResolvedCount — count of resolved CS sessions for the Resolved tab badge.
   */
  getCsResolvedCount: opsChatProcedure
    .query(async () => {
      const db = await getDb();
      if (!db) return { count: 0 };
      const sourceFilter = or(
        eq(conversationSessions.leadSource, "cs-inbound"),
        eq(conversationSessions.leadSource, "cs-inbound-cleaner"),
        eq(conversationSessions.leadSource, "cs_initiated")
      );
      const rows = await db
        .select({ cnt: sql<number>`COUNT(*)` })
        .from(conversationSessions)
        .where(and(sourceFilter, isNotNull(conversationSessions.csResolvedAt)));
      return { count: Number(rows[0]?.cnt ?? 0) };
    }),

  /**
   * csNbaAnalysis — LLM-powered Next Best Action analysis.
   * Reads the full conversation + client context and returns ONE specific, contextual action
   * the agent should take right now — not forced into fixed buckets.
   * Returns: label (short action name), instruction (exactly what to do), ctaType (for icon/color), reason (why).
   */
  csNbaAnalysis: opsChatProcedure
    .input(z.object({
      sessionId: z.number().int().positive(),
      messageHistory: z.string(),
      clientName: z.string().optional(),
      clientProfile: z.string().optional(),
      isAlreadyRecurring: z.boolean().optional(),
    }))
    .mutation(async ({ input }) => {
      const { invokeLLM } = await import("./_core/llm");
      const messages: Array<{ role: string; content: string }> = (() => {
        try { return JSON.parse(input.messageHistory); } catch { return []; }
      })();
      if (messages.length === 0) return { label: "Review conversation", instruction: "Read the full conversation before responding.", ctaType: "info", reason: "" };
      const recent = messages.slice(-20);
      const snippet = recent
        .map((m) => `${m.role === "user" ? "Client" : "Agent"}: ${m.content}`)
        .join("\n");
      const firstName = input.clientName?.split(" ")[0] ?? "the client";
      const profileCtx = input.clientProfile ? `\n\nCLIENT CONTEXT:\n${input.clientProfile}` : "";
      const recurringNote = input.isAlreadyRecurring ? "\nNote: This client is already on a recurring plan." : "";

      const systemPrompt = `You are a senior customer service advisor for Maids in Black, a premium home cleaning company in DC/MD/VA. You are advising an agent who is reading an SMS conversation with a client named ${firstName}.${profileCtx}${recurringNote}

Your job: Read the conversation carefully and identify the SINGLE most important action the agent should take RIGHT NOW. Prioritize actions that make the business more money (upsells, recurring conversions, referrals) whenever the situation naturally allows it — but never at the expense of a service issue that needs to be resolved first.

REVENUE PRIORITY RULES (apply these when there is no urgent service issue):
1. BOOKING JUST CONFIRMED OR COMPLETED → If ${firstName} just booked a one-time clean OR the agent just confirmed a booking, immediately pitch recurring service. Say something like: "Now that we have you booked, have you thought about setting up a recurring schedule? Weekly, bi-weekly, or monthly — recurring clients save 10–15% and get priority scheduling."
2. HAPPY ONE-TIME CUSTOMER (not recurring) → If ${firstName} has had 1+ past cleans and is expressing satisfaction (said 'great', 'love it', 'amazing', 'perfect', etc.), pitch upgrading to bi-weekly or weekly. Mention the discount and priority scheduling.
3. HAPPY RECURRING CUSTOMER → If ${firstName} is already on a recurring plan and says something positive, push a referral. The exact offer: both ${firstName} AND the friend each receive a $50 credit applied to their next clean — but the credit only activates after the referred friend completes their first clean. Use this script: "By the way — we have a referral program where you and a friend each get $50 off. Once they complete their first clean, the $50 credit automatically applies to your next service. Just send us their name and number and we'll reach out to them directly!"
4. RECURRING CUSTOMER ON LOW FREQUENCY (monthly) → If ${firstName} is monthly and happy, suggest upgrading to bi-weekly: "Since you love the service, have you considered switching to bi-weekly? You'd get a 10% discount and your home would stay cleaner between visits."

AVAILABLE ADD-ON SERVICES (upsell these when the client mentions a relevant need):
- Inside Oven cleaning: +$45 — recommend when client mentions oven, cooking smells, or baked-on grease
- Inside Fridge cleaning: +$45 — recommend when client mentions fridge, food smells, or spring cleaning
- Laundry (wash + dry + fold, up to 2 loads): +$35 — recommend when client mentions laundry, clothes, or overwhelm
- Interior Window cleaning: +$60 — recommend when client mentions windows, light, or deep clean
- Organizing (1 area): +$50 — recommend when client mentions clutter, chaos, or organizing
- Move-out/Move-in deep clean: premium pricing — recommend when client mentions moving

Other good instructions:
- "Log into the CRM and reschedule ${firstName}'s booking to next Thursday — she confirmed that date works."
- "Close the booking — ${firstName} agreed to the 3BR deep clean on Friday at 10am. Lock it in and send confirmation."
- "Call ${firstName} now — she's locked out and the team is waiting outside. This can't be resolved over text."
- "Issue a $30 credit and apologize — ${firstName} says the bathroom was missed. Log it in the CRM under her account."
- "Send the quote — ${firstName} asked for pricing on a 2BR move-out clean. Give her a number and ask to book."
- "Ask for a review — ${firstName} just said the clean was amazing. Strike while the iron is hot."
- "Upsell the inside-oven add-on (+$45) — ${firstName} mentioned her oven is a mess and her booking is tomorrow."
- "Confirm the team is on the way — ${firstName} is asking for an ETA. Check the schedule and reply with a time."
- "Pitch recurring service — ${firstName} just confirmed her booking. Follow up with: 'Have you thought about setting up a recurring schedule? Recurring clients save 10–15% and get priority slots.'"
- "Push a referral — ${firstName} is a happy recurring customer. Text her: 'Quick one — we have a referral program: refer a friend and once they complete their first clean, you both get a $50 credit toward your next service. Know anyone who could use a great cleaner? Just send me their name and number!'"
- "Upgrade to bi-weekly — ${firstName} is monthly and just said she loves the service. Mention the 10% bi-weekly discount and cleaner home between visits."

Choose a ctaType that best fits the action:
- "book": closing or confirming a booking
- "crm": action requires logging into the CRM (reschedule, cancel, credit, notes)
- "call": agent should call the client
- "upsell": upselling recurring plan, frequency upgrade, or add-on
- "referral": pushing a referral ($50 off for both)
- "reply": agent should send a specific SMS reply
- "review": asking for a review
- "info": general advisory or wait-and-see

Also include a "prefillScript" field: for ctaType "reply", "upsell", or "referral", write the exact SMS message the agent should send (ready to copy-send, in first person as the agent, warm and friendly tone, max 2 sentences). For other ctaTypes, set prefillScript to null.

Respond ONLY with valid JSON, no markdown:
{"label": "Close Booking", "instruction": "Lock in the 3BR deep clean for Friday 10am — client confirmed.", "ctaType": "book", "reason": "Client said 'that works, let\'s do it' after you quoted Friday.", "prefillScript": null}`;

      const result = await invokeLLM({
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: `CONVERSATION:\n${snippet}\n\nRespond with JSON now.` },
        ],
        response_format: { type: "json_object" } as any,
      });
      const raw = ((result.choices?.[0]?.message?.content as string) ?? "").trim();
      try {
        const parsed = JSON.parse(raw) as { label: string; instruction: string; ctaType: string; reason: string; prefillScript?: string | null };
        const validCtaTypes = ["book", "crm", "call", "upsell", "reply", "review", "referral", "info"] as const;
        const ctaType = validCtaTypes.includes(parsed.ctaType as any) ? parsed.ctaType as typeof validCtaTypes[number] : "info";
        return {
          label: parsed.label ?? "Next Action",
          instruction: parsed.instruction ?? "",
          ctaType,
          reason: parsed.reason ?? "",
          prefillScript: parsed.prefillScript ?? null,
        };
      } catch {
        return { label: "Review conversation", instruction: "Read the full context before responding.", ctaType: "info" as const, reason: "", prefillScript: null };
      }
    }),

  /**
   * Fetch ownership state for a list of issue keys.
   */
  getIssueOwnership: opsChatProcedure
    .input(z.object({ issueKeys: z.array(z.string()).max(100) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db || input.issueKeys.length === 0) return [];
      const rows = await db
        .select()
        .from(issueOwnership)
        .where(inArray(issueOwnership.issueKey, input.issueKeys));
      return rows;
    }),

  /**
   * Claim an issue (assign yourself as owner).
   */
  claimIssue: opsChatProcedure
    .input(z.object({ issueKey: z.string().max(128), claimedBy: z.string().max(128) }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const now = Date.now();
      await db
        .insert(issueOwnership)
        .values({ issueKey: input.issueKey, claimedBy: input.claimedBy, claimedAt: now })
        .onDuplicateKeyUpdate({ set: { claimedBy: input.claimedBy, claimedAt: now, resolvedAt: null, resolvedBy: null } });
      // Auto-post system event comment
      await db.insert(issueComments).values({
        issueKey: input.issueKey,
        authorName: "system",
        body: `${input.claimedBy} claimed this issue`,
        type: "system",
        createdAt: now,
      });
      return { ok: true };
    }),

  /**
   * Mark an issue as resolved.
   */
  resolveIssueOwnership: opsChatProcedure
    .input(z.object({ issueKey: z.string().max(128), resolvedBy: z.string().max(128) }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const now = Date.now();
      await db
        .insert(issueOwnership)
        .values({ issueKey: input.issueKey, resolvedAt: now, resolvedBy: input.resolvedBy })
        .onDuplicateKeyUpdate({ set: { resolvedAt: now, resolvedBy: input.resolvedBy } });
      // Auto-post system event comment
      await db.insert(issueComments).values({
        issueKey: input.issueKey,
        authorName: "system",
        body: `${input.resolvedBy} marked this issue resolved`,
        type: "system",
        createdAt: now,
      });
      // If this is an alert-type issue (key = "alert-{jobId}-{ts}"), also resolve
      // the underlying issue_flags row so the alert stops reappearing on next poll.
      const alertMatch = input.issueKey.match(/^alert-(\d+)-/);
      if (alertMatch) {
        const jobId = parseInt(alertMatch[1], 10);
        // Resolve all open flags for this job
        await db
          .update(issueFlags)
          .set({ resolvedAt: now, resolvedByName: input.resolvedBy, resolutionNote: "Resolved via Issues panel" })
          .where(and(eq(issueFlags.cleanerJobId, jobId), isNull(issueFlags.resolvedAt)));
        // Clear the job's flagged state
        await db
          .update(cleanerJobs)
          .set({ flagged: 0 })
          .where(eq(cleanerJobs.id, jobId));
      }
      return { ok: true };
    }),

  /**
   * Fetch all comments for a given issueKey, ordered oldest-first.
   */
  getIssueComments: opsChatProcedure
    .input(z.object({ issueKey: z.string().max(128) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const rows = await db
        .select()
        .from(issueComments)
        .where(eq(issueComments.issueKey, input.issueKey))
        .orderBy(issueComments.createdAt);
      return rows.map(r => ({
        id: r.id,
        issueKey: r.issueKey,
        authorName: r.authorName,
        body: r.body,
        type: r.type as "text" | "system",
        createdAt: r.createdAt,
      }));
    }),

  /**
   * Add a comment (or system event) to an issue thread.
   */
  addIssueComment: opsChatProcedure
    .input(z.object({
      issueKey: z.string().max(128),
      authorName: z.string().max(128),
      body: z.string().max(2000),
      type: z.enum(["text", "system"]).default("text"),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const now = Date.now();
      await db.insert(issueComments).values({
        issueKey: input.issueKey,
        authorName: input.authorName,
        body: input.body,
        type: input.type,
        createdAt: now,
      });
      // Broadcast so all connected agents see the comment instantly
      const { broadcastOpsUpdate } = await import("./sseBroadcast");
      broadcastOpsUpdate("issue_comment", { issueKey: input.issueKey });
      return { ok: true, createdAt: now };
    }),

  /**
   * Use LLM to prefill issue fields from a chat message body.
   */
  prefillIssueFromComment: opsChatProcedure
    .input(z.object({ commentBody: z.string().max(2000) }))
    .mutation(async ({ input }) => {
      const { invokeLLM } = await import("./_core/llm");
      const result = await invokeLLM({
        messages: [
          { role: "system", content: "You are an operations assistant. Given a chat message, extract a short issue title (max 8 words), a severity (Critical/High/Medium/Low), a team name (e.g. Dispatch, Cleaning, Office), and a customer name if mentioned. Respond in JSON with keys: title, severity, team, customer." },
          { role: "user", content: input.commentBody },
        ],
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "issue_prefill",
            strict: true,
            schema: {
              type: "object",
              properties: {
                title: { type: "string" },
                severity: { type: "string" },
                team: { type: "string" },
                customer: { type: "string" },
              },
              required: ["title", "severity", "team", "customer"],
              additionalProperties: false,
            },
          },
        },
      });
      const raw = result?.choices?.[0]?.message?.content ?? "{}";
      const parsed = JSON.parse(typeof raw === "string" ? raw : JSON.stringify(raw));
      return {
        title: parsed.title ?? "",
        severity: ["Critical", "High", "Medium", "Low"].includes(parsed.severity) ? parsed.severity : "Medium",
        team: parsed.team ?? "",
        customer: parsed.customer ?? "",
      };
    }),

  /**
   * Convert a chat message to a manual issue (creates a general_issue opsChatMessage).
   */
  convertChatMessageToIssue: opsChatProcedure
    .input(z.object({
      messageId: z.number().int(),
      title: z.string().max(256),
      severity: z.string().max(32),
      team: z.string().max(128),
      customer: z.string().max(256),
      authorName: z.string().max(128),
      channel: z.string().max(64),
      sourceMessageBody: z.string().max(2000).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const now = Date.now();
      const issueKey = `issue-${now}-${Math.random().toString(36).slice(2, 8)}`;
      const meta = JSON.stringify({
        issueTitle: input.title,
        issueSeverity: input.severity,
        issueTeam: input.team,
        issueCustomer: input.customer,
        sourceMessageId: input.messageId,
        sourceMessageBody: input.sourceMessageBody ?? null,
        raisedBy: input.authorName,
        ts: now,
      });
      await db.insert(opsChatMessages).values({
        channel: input.channel,
        authorName: input.authorName,
        body: input.title,
        quickAction: "general_issue",
        metadata: meta,
        createdAt: new Date(now),
      });
      await db.insert(issueOwnership).values({
        issueKey,
      });
      return { ok: true, newIssueKey: issueKey };
    }),

  /**
   * dismissSystemCard — delete a system-generated ops chat message by ID.
   * Used by the UI to dismiss alert cards like sync_watchdog.
   * Only allows deletion of messages with authorRole = 'system'.
   */
  dismissSystemCard: opsChatProcedure
    .input(z.object({ messageId: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const [msg] = await db
        .select({ id: opsChatMessages.id, authorRole: opsChatMessages.authorRole })
        .from(opsChatMessages)
        .where(eq(opsChatMessages.id, input.messageId))
        .limit(1);
      if (!msg) throw new TRPCError({ code: "NOT_FOUND", message: "Message not found" });
      if (msg.authorRole !== "system") throw new TRPCError({ code: "FORBIDDEN", message: "Can only dismiss system messages" });
      await db.delete(opsChatMessages).where(eq(opsChatMessages.id, input.messageId));
      return { success: true };
    }),

  /**
   * opsChat.getPendingSuperAlerts — returns unacknowledged super-alerts for the
   * calling agent. Uses ctx.opsCaller.name from the session cookie — no client-
   * provided agentName needed, which eliminates name-mismatch bugs.
   */
  getPendingSuperAlerts: opsChatProcedure
    .query(async ({ ctx }) => {
      const db = await getDb();
      if (!db) return [];
      const callerName = ctx.opsCaller.name;
      if (!callerName) return [];
      // Only the last 24 hours (owner-approved 2026-12-23): older unanswered ones stop popping up; nothing is changed or deleted.
      const since = new Date(Date.now() - SUPER_ALERT_SHOW_MS);
      const rows = await db
        .select()
        .from(chatSuperAlerts)
        .where(
          and(
            eq(chatSuperAlerts.targetAgentName, callerName),
            isNull(chatSuperAlerts.repliedAt),
            gte(chatSuperAlerts.createdAt, since)
          )
        )
        .orderBy(chatSuperAlerts.createdAt)
        .limit(20);
      return rows;
    }),

  /**
   * opsChat.acknowledgeSuperAlert — marks a super-alert as replied (dismissed).
   */
  acknowledgeSuperAlert: opsChatProcedure
    .input(z.object({ alertId: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db
        .update(chatSuperAlerts)
        .set({ repliedAt: Date.now() })
        .where(eq(chatSuperAlerts.id, input.alertId));
      return { success: true };
    }),

  /**
   * opsChat.getSuperAlertMessageIds — returns the distinct set of message IDs
   * that triggered super-alerts in the given channel (for badge rendering).
   * Only returns IDs from the last 7 days to keep the result set small.
   */
  getSuperAlertMessageIds: opsChatProcedure
    .input(z.object({ channel: z.string().min(1).max(64).default("command") }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const rows = await db
        .selectDistinct({ messageId: chatSuperAlerts.messageId })
        .from(chatSuperAlerts)
        .where(
          and(
            eq(chatSuperAlerts.channel, input.channel),
            gte(chatSuperAlerts.createdAt, sevenDaysAgo)
          )
        );
      return rows.map(r => r.messageId);
    }),

  /**
   * voiceCommand — parse a voice transcript into a structured command.
   * Supports: action="text", "call", "remind", "chat" (all explicit).
   * Returns action="unknown" for anything that doesn't clearly match a supported command.
   * When action="text": polishes the message with LLM and looks up the client.
   * needsSearch=true when the client name wasn't found — frontend shows a search box.
   */
  voiceCommand: opsChatProcedure
    .input(z.object({
      transcript: z.string().min(1).max(500),
    }))
    .mutation(async ({ input }) => {
      const { invokeLLM } = await import("./_core/llm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });

      // Step 1: Extract intent + write message in full CS-chat friendly quality from the start
      const csPrompt = buildSystemPrompt();
      const intentResult = await invokeLLM({
        messages: [
          {
            role: "system",
            content: `You are a voice command parser for a cleaning business operations app.
Extract the intent from the voice command transcript.
Return JSON only, no explanation.
Supported actions:
- "text": user wants to send a text/SMS to a client. Extract the client name and write the SMS message.
- "call": user wants to make a phone call to a client. Extract the client name and write the opening script Ava (the AI voice) will say.
- "remind": user wants to set a reminder about a client or task. Extract the name (or null if no specific person) and the time expression (e.g. "30 minutes", "1 hour", "3pm"). Put the time expression in the "scenario" field. Write a short reminder note in "message".
- "chat": user explicitly says "post in chat", "send chat", "post to chat", or "ops chat". This is for posting a message to the internal ops chat channel.
- "status": user wants to know the current job status or location of a client's team. Phrases like "where is", "status of", "what's the status", "where are they". Extract the client name.
- "unknown": the transcript does not match text/call/remind/chat/status. Use this when the intent is ambiguous or unrecognized.

For "text" action, write the SMS message using this EXACT quality standard:
${csPrompt}

=== TONE OVERRIDE FOR VOICE COMMANDS ===
This is a FRIENDLY message. Be warm, personal, and upbeat. Use the customer's name.
You MUST include at least 1 emoji (1–2 max) placed naturally — e.g. 😊 👋 🙏 💛 ✨ 💪.
A message with ZERO emoji is WRONG.
Write until the message feels complete and warm.

For "call" action, write a short natural opening script (2-3 sentences) that Ava will say when the client picks up.
Be warm and professional. State the reason for the call clearly. No emoji (it's spoken).
Example: "Hi Maria, this is Ava calling from Maids in Black. I just wanted to let you know that our team is running about 20 minutes behind schedule today. We'll be there as soon as possible — thank you so much for your patience!"

Examples:
- "Text Maria: we're running late, be there in 20" → {"action":"text","name":"Maria","message":"Hey Maria! Just wanted to give you a heads up — we're running a little behind but we'll be there in about 20 minutes. Hang tight! 😊","scenario":null}
- "Call Rohan and tell him we're running late, be there in 20" → {"action":"call","name":"Rohan","message":"Hi Rohan, this is Ava calling from Maids in Black. I wanted to let you know our team is running a little behind today but we'll be there in about 20 minutes. Thank you so much for your patience!","scenario":"running late, arriving in 20 minutes"}
- "Text Sarah the job is done" → {"action":"text","name":"Sarah","message":"Hi Sarah! Just finished up and everything looks great! 🏡 Let us know if there's anything you'd like us to touch up.","scenario":null}
- "Remind me about Maria in 30 minutes" → {"action":"remind","name":"Maria","message":"Follow up with Maria","scenario":"30 minutes"}
- "Set a reminder for Rohan in 1 hour" → {"action":"remind","name":"Rohan","message":"Check in with Rohan","scenario":"1 hour"}
- "Remind me to call Sarah at 3pm" → {"action":"remind","name":"Sarah","message":"Call Sarah","scenario":"3pm"}
- "Post in chat: anyone available for a pickup?" → {"action":"chat","name":null,"message":"anyone available for a pickup?","scenario":null}
- "Send chat: team meeting at 2pm" → {"action":"chat","name":null,"message":"team meeting at 2pm","scenario":null}
- "Where is Maria's team?" → {"action":"status","name":"Maria","message":null,"scenario":null}
- "What's the status on Rohan?" → {"action":"status","name":"Rohan","message":null,"scenario":null}
- "Show me today's jobs" → {"action":"unknown","name":null,"message":null,"scenario":null}
- "What time is it?" → {"action":"unknown","name":null,"message":null,"scenario":null}`,
          },
          { role: "user", content: input.transcript },
        ],
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "voice_command",
            strict: true,
            schema: {
              type: "object",
              properties: {
                action: { type: "string", enum: ["text", "call", "remind", "chat", "status", "unknown"] },
                name: { type: ["string", "null"] },
                message: { type: ["string", "null"] },
                scenario: { type: ["string", "null"] },
              },
              required: ["action", "name", "message", "scenario"],
              additionalProperties: false,
            },
          },
        },
      });

      let parsed: { action: string; name: string | null; message: string | null; scenario: string | null };
      try {
        parsed = JSON.parse(intentResult.choices[0].message.content as string);
      } catch {
        return { action: "unknown" as const, matches: [] as Array<{ sessionId: number; name: string; phone: string }>, message: null, needsSearch: false, detectedName: null };
      }

      if (parsed.action === "remind") {
        return {
          action: "remind" as const,
          matches: [] as Array<{ sessionId: number; name: string; phone: string; lastJobDate: string | null; lastJobTime: string | null; lastJobTeam: string | null }>,
          message: parsed.message,
          needsSearch: false,
          detectedName: parsed.name,
          scenario: parsed.scenario, // time expression e.g. "30 minutes"
        };
      }

      if (parsed.action === "chat") {
        return { action: "chat" as const, matches: [] as Array<{ sessionId: number; name: string; phone: string; lastJobDate: string | null; lastJobTime: string | null; lastJobTeam: string | null }>, message: parsed.message, needsSearch: false, detectedName: null, scenario: null };
      }

      if (parsed.action === "status" && parsed.name) {
        // Look up today's job for this client by name
        const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
        const nameLikeStatus = `%${parsed.name.trim()}%`;
        const statusJobs = await db
          .select({
            id: cleanerJobs.id,
            customerName: cleanerJobs.customerName,
            teamName: cleanerJobs.teamName,
            jobStatus: cleanerJobs.jobStatus,
            serviceDateTime: cleanerJobs.serviceDateTime,
            jobAddress: cleanerJobs.jobAddress,
            etaTimestamp: cleanerJobs.etaTimestamp,
            delayMinutes: cleanerJobs.delayMinutes,
            updatedAt: cleanerJobs.updatedAt,
            jobDate: cleanerJobs.jobDate,
          })
          .from(cleanerJobs)
          .where(and(
            eq(cleanerJobs.jobDate, today),
            like(cleanerJobs.customerName, nameLikeStatus),
          ))
          .orderBy(desc(cleanerJobs.serviceDateTime))
          .limit(3);

        if (statusJobs.length === 0) {
          return {
            action: "status" as const,
            matches: [] as Array<{ sessionId: number; name: string; phone: string; lastJobDate: string | null; lastJobTime: string | null; lastJobTeam: string | null }>,
            message: null,
            needsSearch: false,
            detectedName: parsed.name,
            scenario: null,
            statusJob: null,
            statusNotFound: true,
          };
        }

        const job = statusJobs[0];
        return {
          action: "status" as const,
          matches: [] as Array<{ sessionId: number; name: string; phone: string; lastJobDate: string | null; lastJobTime: string | null; lastJobTeam: string | null }>,
          message: null,
          needsSearch: false,
          detectedName: parsed.name,
          scenario: null,
          statusJob: {
            id: job.id,
            customerName: job.customerName ?? parsed.name,
            teamName: job.teamName ?? "Unknown team",
            jobStatus: job.jobStatus ?? null,
            serviceDateTime: job.serviceDateTime ?? null,
            jobAddress: job.jobAddress ?? null,
            etaTimestamp: job.etaTimestamp ?? null,
            delayMinutes: job.delayMinutes ?? null,
            updatedAt: job.updatedAt.toISOString(),
            jobDate: job.jobDate,
          },
          statusNotFound: false,
        };
      }

      if (parsed.action === "unknown" || (parsed.action !== "text" && parsed.action !== "call") || !parsed.name) {
        return { action: "unknown" as const, matches: [] as Array<{ sessionId: number; name: string; phone: string; lastJobDate: string | null; lastJobTime: string | null; lastJobTeam: string | null }>, message: null, needsSearch: false, detectedName: null, scenario: null };
      }

      // Step 2: Look up client by name in conversation_sessions
      const nameLike = `%${parsed.name.trim()}%`;
      const sessions = await db
        .select({
          id: conversationSessions.id,
          leadName: conversationSessions.leadName,
          leadPhone: conversationSessions.leadPhone,
        })
        .from(conversationSessions)
        .where(like(conversationSessions.leadName, nameLike))
        .limit(5);

      const filteredSessions = sessions.filter(s => s.leadPhone);

      // Step 3: For each match, look up their most recent job (serviceDateTime + teamName)
      // Use REGEXP_REPLACE to strip non-digits for matching — leadPhone is E.164 (+1XXXXXXXXXX)
      // while customerPhone in cleaner_jobs may be stored in different formats
      const matchesWithJob = await Promise.all(
        filteredSessions.map(async s => {
          // Strip to last 10 digits for a format-agnostic match
          const p10 = s.leadPhone!.replace(/\D/g, "").slice(-10);
          const recentJobs = await db
            .select({
              serviceDateTime: cleanerJobs.serviceDateTime,
              teamName: cleanerJobs.teamName,
              jobDate: cleanerJobs.jobDate,
            })
            .from(cleanerJobs)
            .where(sql`REGEXP_REPLACE(${cleanerJobs.customerPhone}, '[^0-9]', '') LIKE ${'%' + p10}`)
            .orderBy(desc(cleanerJobs.jobDate))
            .limit(1);
          const job = recentJobs[0] ?? null;
          return {
            sessionId: s.id,
            name: s.leadName ?? "Unknown",
            phone: s.leadPhone!,
            lastJobDate: job?.jobDate ?? null,
            lastJobTime: job?.serviceDateTime ?? null,
            lastJobTeam: job?.teamName ?? null,
          };
        })
      );

      const actionType = parsed.action as "text" | "call" | "remind";

      // Auto-rewrite text messages with the gold-standard CS prompt before returning
      let finalMessage = parsed.message;
      if (actionType === "text" && parsed.message) {
        try {
          const { invokeLLM } = await import("./_core/llm");
          const csSystemPrompt = buildSystemPrompt();
          const toneOverride = `=== TONE OVERRIDE FOR THIS REWRITE ===
This is a FRIENDLY rewrite. Be warm, personal, and upbeat. Use the customer's name.
You MUST include at least 1 emoji (1–2 max) placed naturally — e.g. 😊 👋 🙏 💛 ✨ 💪.
A friendly message with ZERO emoji is WRONG. Do not skip the emoji.
Write until the message feels complete and warm — not like a ticket being closed.`;
          const systemPrompt = `${csSystemPrompt}\n\n${toneOverride}\n\nWrite ONLY the SMS text. No explanation, no quotes around it, no preamble.`;
          const customerName = matchesWithJob.length > 0 ? matchesWithJob[0].name : (parsed.name ?? "Customer");
          const userPrompt = `Customer name: ${customerName}\n${parsed.scenario ? `Context: ${parsed.scenario}` : ""}\nOriginal message to rewrite: ${parsed.message}\nTone: friendly`;
          const rewriteResult = await invokeLLM({
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
          });
          let rewritten = ((rewriteResult.choices[0].message.content as string) ?? "").trim();
          // Guarantee emoji for friendly tone
          const emojiRegex = /\p{Emoji_Presentation}|\p{Extended_Pictographic}/u;
          if (!emojiRegex.test(rewritten)) rewritten = rewritten + " 😊";
          finalMessage = rewritten;
        } catch {
          // Fall back to original parsed message if rewrite fails
        }
      }

      // If no matches found, return needsSearch=true so frontend shows a search box
      if (matchesWithJob.length === 0) {
        return {
          action: actionType,
          matches: [] as Array<{ sessionId: number; name: string; phone: string; lastJobDate: string | null; lastJobTime: string | null; lastJobTeam: string | null }>,
          message: finalMessage,
          needsSearch: true,
          detectedName: parsed.name,
          scenario: parsed.scenario,
        };
      }

      return {
        action: actionType,
        matches: matchesWithJob,
        message: finalMessage,
        needsSearch: false,
        detectedName: parsed.name,
        scenario: parsed.scenario,
      };
    }),

  /**
   * rewriteVoiceMessage — rewrite a voice command message with a specific tone.
   * Uses the same CS chat system prompt quality.
   */
  rewriteVoiceMessage: opsChatProcedure
    .input(z.object({
      rawMessage: z.string().min(1).max(500),
      customerName: z.string().min(1).max(100),
      tone: z.enum(["friendly", "professional", "casual"]),
      context: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { invokeLLM } = await import("./_core/llm");

      // Use the verbatim CS chat system prompt (same gold-standard used in the inbox auto-draft)
      const csSystemPrompt = buildSystemPrompt();

      // Append tone-specific override instructions on top of the CS chat prompt
      const toneOverride: Record<string, string> = {
        friendly: `=== TONE OVERRIDE FOR THIS REWRITE ===
This is a FRIENDLY rewrite. Be warm, personal, and upbeat. Use the customer's name.
You MUST include at least 1 emoji (1–2 max) placed naturally — e.g. 😊 👋 🙏 💛 ✨ 💪.
A friendly message with ZERO emoji is WRONG. Do not skip the emoji.
Write until the message feels complete and warm — not like a ticket being closed.`,
        professional: `=== TONE OVERRIDE FOR THIS REWRITE ===
This is a PROFESSIONAL rewrite. Polished and clear. No emoji. Formal but not cold.
Concise. Sounds like a well-run business communicating professionally.`,
        casual: `=== TONE OVERRIDE FOR THIS REWRITE ===
This is a CASUAL rewrite. Short, conversational, like a quick text from a friend.
1–2 sentences max. No corporate language. Natural and relaxed. 0–1 emoji max.`,
      };

      const systemPrompt = `${csSystemPrompt}

${toneOverride[input.tone]}

Write ONLY the SMS text. No explanation, no quotes around it, no preamble.`;

      const userPrompt = `Customer name: ${input.customerName}\n${input.context ? `Context: ${input.context}` : ""}\nOriginal message to rewrite: ${input.rawMessage}\nTone: ${input.tone}`;

      const result = await invokeLLM({
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      });

      let rewritten = ((result.choices[0].message.content as string) ?? "").trim();

      // Post-processing guarantee: if friendly tone has no emoji, append one
      if (input.tone === "friendly") {
        const emojiRegex = /\p{Emoji_Presentation}|\p{Extended_Pictographic}/u;
        if (!emojiRegex.test(rewritten)) {
          rewritten = rewritten + " 😊";
        }
      }

      return { message: rewritten };
    }),

  /**
   * searchClients — search conversation_sessions by name for the voice command contact picker.
   */
  searchClients: opsChatProcedure
    .input(z.object({ query: z.string().min(1).max(100) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const nameLike = `%${input.query.trim()}%`;
      const sessions = await db
        .select({
          id: conversationSessions.id,
          leadName: conversationSessions.leadName,
          leadPhone: conversationSessions.leadPhone,
        })
        .from(conversationSessions)
        .where(like(conversationSessions.leadName, nameLike))
        .limit(8);
      const filtered = sessions.filter(s => s.leadPhone);
      return Promise.all(
        filtered.map(async s => {
          const p10 = s.leadPhone!.replace(/\D/g, "").slice(-10);
          const recentJobs = await db
            .select({
              serviceDateTime: cleanerJobs.serviceDateTime,
              teamName: cleanerJobs.teamName,
              jobDate: cleanerJobs.jobDate,
            })
            .from(cleanerJobs)
            .where(sql`REGEXP_REPLACE(${cleanerJobs.customerPhone}, '[^0-9]', '') LIKE ${'%' + p10}`)
            .orderBy(desc(cleanerJobs.jobDate))
            .limit(1);
          const job = recentJobs[0] ?? null;
          return {
            sessionId: s.id,
            name: s.leadName ?? "Unknown",
            phone: s.leadPhone!,
            lastJobDate: job?.jobDate ?? null,
            lastJobTime: job?.serviceDateTime ?? null,
            lastJobTeam: job?.teamName ?? null,
          };
        })
      );
    }),

  /**
   * postVoiceCallCard — insert a voice_call_completed card into the ops command channel.
   * Called from the client when the call poll resolves to a terminal state.
   */
  postVoiceCallCard: opsChatProcedure
    .input(z.object({
      contactName: z.string(),
      contactPhone: z.string().optional(),
      script: z.string().optional(),
      outcome: z.enum(["completed", "voicemail", "no_answer", "failed"]),
      summary: z.string().optional(),
      durationSeconds: z.number().optional(),
      triggeredBy: z.string(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      await db.insert(opsChatMessages).values({
        channel: "command",
        authorName: "📞 Call",
        authorRole: "system",
        body: `📞 ${input.contactName} called via voice command — ${input.outcome}`,
        quickAction: "voice_call_completed",
        metadata: JSON.stringify({
          contactName: input.contactName,
          contactPhone: input.contactPhone ?? "",
          script: input.script ?? "",
          outcome: input.outcome,
          summary: input.summary ?? "",
          durationSeconds: input.durationSeconds ?? null,
          triggeredBy: input.triggeredBy,
        }),
      });
      const { broadcastOpsUpdate } = await import("./sseBroadcast");
      broadcastOpsUpdate("new_message", { channel: "command" });
      return { success: true };
    }),

  // ── Customer mention search ───────────────────────────────────────────────
  /** Search customers by name for @mention autocomplete and auto-detect */
  searchCustomers: opsChatProcedure
    .input(z.object({ query: z.string().min(1).max(80) }))
    .query(async ({ input }) => {
      const db = await getDb();
      const q = `%${input.query.trim()}%`;
      // Get distinct customers by phone, aggregate stats
      const rows = await db
        .select({
          phone: completedJobs.phone,
          name: completedJobs.name,
          firstName: completedJobs.firstName,
          email: completedJobs.email,
          address: completedJobs.address,
          frequency: completedJobs.frequency,
          lastBookingPrice: completedJobs.lastBookingPrice,
          jobDate: completedJobs.jobDate,
        })
        .from(completedJobs)
        .where(or(like(completedJobs.name, q), like(completedJobs.phone, q)))
        .orderBy(desc(completedJobs.jobDate))
        .limit(50);

      // Deduplicate by phone, aggregate LTV + clean count
      const byPhone = new Map<string, {
        phone: string; name: string; firstName: string | null;
        email: string | null; address: string | null;
        frequency: string | null; lastJobDate: string | null;
        ltv: number; totalCleans: number;
      }>();
      for (const r of rows) {
        const key = r.phone;
        const existing = byPhone.get(key);
        if (existing) {
          existing.ltv += r.lastBookingPrice ?? 0;
          existing.totalCleans += 1;
          if (!existing.lastJobDate || (r.jobDate && r.jobDate > existing.lastJobDate)) {
            existing.lastJobDate = r.jobDate ?? null;
          }
        } else {
          byPhone.set(key, {
            phone: key,
            name: r.name ?? "",
            firstName: r.firstName ?? null,
            email: r.email ?? null,
            address: r.address ?? null,
            frequency: r.frequency ?? null,
            lastJobDate: r.jobDate ?? null,
            ltv: r.lastBookingPrice ?? 0,
            totalCleans: 1,
          });
        }
      }

      // Also search cleanerJobs for customers not yet in completedJobs (new/upcoming bookings)
      const liveSearchRows = await db
        .select({
          customerPhone: cleanerJobs.customerPhone,
          customerName: cleanerJobs.customerName,
          jobAddress: cleanerJobs.jobAddress,
          frequency: cleanerJobs.frequency,
          jobRevenue: cleanerJobs.jobRevenue,
          jobDate: cleanerJobs.jobDate,
        })
        .from(cleanerJobs)
        .where(like(cleanerJobs.customerName, q))
        .orderBy(desc(cleanerJobs.jobDate))
        .limit(30);
      for (const r of liveSearchRows) {
        if (!r.customerPhone) continue;
        const digits10 = r.customerPhone.replace(/\D/g, "").slice(-10);
        const e164Key = `+1${digits10}`;
        // Only add if not already found in completedJobs
        if (!byPhone.has(e164Key) && !byPhone.has(r.customerPhone)) {
          byPhone.set(e164Key, {
            phone: e164Key,
            name: r.customerName ?? "",
            firstName: null,
            email: null,
            address: r.jobAddress ?? null,
            frequency: r.frequency ?? null,
            lastJobDate: r.jobDate ?? null,
            ltv: parseFloat(r.jobRevenue ?? "0") || 0,
            totalCleans: 1,
          });
        }
      }

      const topCustomers = Array.from(byPhone.values())
        .sort((a, b) => b.totalCleans - a.totalCleans)
        .slice(0, 8);
      // Look up the most recently assigned team for each customer phone.
      // completedJobs.phone is E.164 (+17025551234), cleanerJobs.customerPhone is raw
      // formatted from Launch27 (e.g. "(702) 555-1234" or "702-555-1234").
      // Normalize both sides to the last 10 digits for comparison.
      const phones = topCustomers.map(c => c.phone).filter(Boolean);
      // Strip non-digits and take last 10 chars for each E.164 phone
      const phoneDigits = phones.map(p => p.replace(/\D/g, "").slice(-10));
      const teamRows = phoneDigits.length > 0
        ? await db
            .select({
              customerPhone: cleanerJobs.customerPhone,
              teamName: cleanerJobs.teamName,
              cleanerName: cleanerJobs.cleanerName,
              teamPhone: cleanerProfiles.phone,
              jobDate: cleanerJobs.jobDate,
            })
            .from(cleanerJobs)
            .leftJoin(cleanerProfiles, eq(cleanerJobs.cleanerProfileId, cleanerProfiles.id))
            .where(
              // Normalize cleanerJobs.customerPhone to last 10 digits for comparison
              inArray(
                sql`RIGHT(REGEXP_REPLACE(${cleanerJobs.customerPhone}, '[^0-9]', ''), 10)`,
                phoneDigits
              )
            )
            .orderBy(desc(cleanerJobs.jobDate))
            .limit(phoneDigits.length * 5)
        : [];
      // Pick the most recent team row AND most recent jobDate per normalized 10-digit phone
      const teamByPhone = new Map<string, { teamName: string | null; teamPhone: string | null }>();
      const liveLastJobByPhone = new Map<string, string>(); // digits10 -> most recent jobDate from cleanerJobs
      for (const r of teamRows) {
        const digits = (r.customerPhone ?? "").replace(/\D/g, "").slice(-10);
        if (!digits) continue;
        if (!teamByPhone.has(digits)) {
          teamByPhone.set(digits, {
            teamName: r.teamName ?? r.cleanerName ?? null,
            teamPhone: r.teamPhone ?? null,
          });
        }
        // Track most recent jobDate from cleanerJobs per customer
        const existing = liveLastJobByPhone.get(digits);
        if (r.jobDate && (!existing || r.jobDate > existing)) {
          liveLastJobByPhone.set(digits, r.jobDate);
        }
      }
      const customers = topCustomers.map(c => {
        const digits10 = c.phone.replace(/\D/g, "").slice(-10);
        const liveDate = liveLastJobByPhone.get(digits10) ?? null;
        // Use whichever date is more recent: completedJobs or cleanerJobs
        const resolvedLastJobDate = (!c.lastJobDate && liveDate)
          ? liveDate
          : (c.lastJobDate && liveDate && liveDate > c.lastJobDate)
            ? liveDate
            : c.lastJobDate;
        return {
          ...c,
          lastJobDate: resolvedLastJobDate,
          isVip: c.totalCleans >= 5,
          city: c.address ? c.address.split(",").slice(-2, -1)[0]?.trim() ?? "" : "",
          // Look up by normalized 10-digit key
          teamName: teamByPhone.get(digits10)?.teamName ?? null,
          teamPhone: teamByPhone.get(digits10)?.teamPhone ?? null,
        };
      });
      return { customers };
    }),

  /** Get AI context summary for a customer mention card */
  getCustomerContext: opsChatProcedure
    .input(z.object({ phone: z.string(), name: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();

      // Get all jobs for this customer
      const jobs = await db
        .select({
          jobDate: completedJobs.jobDate,
          frequency: completedJobs.frequency,
          lastBookingPrice: completedJobs.lastBookingPrice,
          address: completedJobs.address,
          serviceType: completedJobs.serviceType,
        })
        .from(completedJobs)
        .where(eq(completedJobs.phone, input.phone))
        .orderBy(desc(completedJobs.jobDate))
        .limit(10);

      // Get open quotes
      const p10 = input.phone.replace(/\D/g, "").slice(-10);
      const openQuotes = await db
        .select({ id: quoteLeads.id, createdAt: quoteLeads.createdAt, totalPrice: quoteLeads.totalPrice })
        .from(quoteLeads)
        .where(sql`REGEXP_REPLACE(${quoteLeads.phone}, '[^0-9]', '') LIKE ${'%' + p10}`)
        .orderBy(desc(quoteLeads.createdAt))
        .limit(3);

      // Also check cleanerJobs for most recent job date (covers today's jobs not yet in completedJobs)
      const liveJobRows = await db
        .select({ jobDate: cleanerJobs.jobDate })
        .from(cleanerJobs)
        .where(sql`REGEXP_REPLACE(${cleanerJobs.customerPhone}, '[^0-9]', '') = ${p10}`)
        .orderBy(desc(cleanerJobs.jobDate))
        .limit(1);
      const liveLastJobDate = liveJobRows[0]?.jobDate ?? null;
      const totalCleans = jobs.length;
      const ltv = jobs.reduce((s, j) => s + (j.lastBookingPrice ?? 0), 0);
      const lastJob = jobs[0];
      const frequency = lastJob?.frequency ?? "Unknown";
      // Pick the most recent date from either completedJobs or cleanerJobs
      const completedLastDate = lastJob?.jobDate ?? null;
      const resolvedLastJobDate = (!completedLastDate && liveLastJobDate)
        ? liveLastJobDate
        : (completedLastDate && liveLastJobDate && liveLastJobDate > completedLastDate)
          ? liveLastJobDate
          : completedLastDate;

      // Build AI context summary
      const { invokeLLM } = await import("./_core/llm");
      const contextLines = [
        `Customer: ${input.name}`,
        `Total cleans: ${totalCleans}`,
        `LTV: $${ltv}`,
        `Frequency: ${frequency}`,
        `Last job: ${resolvedLastJobDate ?? "unknown"}`,
        openQuotes.length > 0 ? `Open quotes: ${openQuotes.length} (latest: $${openQuotes[0].totalPrice ?? "?"})`  : "No open quotes",
      ];

      const llmResult = await invokeLLM({
        messages: [
          { role: "system", content: "You are a concise CRM assistant for a home cleaning company. Write 2 sentences max. Be specific and actionable. No fluff." },
          { role: "user", content: `Summarize this customer's situation and recommend the single best next action:\n${contextLines.join("\n")}` },
        ],
      });

      const aiSummary = llmResult?.choices?.[0]?.message?.content ?? "";

      // Recent timeline (last 4 events)
      const timeline = jobs.slice(0, 4).map(j => ({
        date: j.jobDate ?? "",
        label: `${j.serviceType ?? "Clean"} — $${j.lastBookingPrice ?? "?"}`,
      }));

      return {
        totalCleans,
        ltv,
        frequency,
        lastJobDate: resolvedLastJobDate,
        openQuotes: openQuotes.map(q => ({ id: q.id, totalPrice: q.totalPrice })),
        aiSummary,
        timeline,
        isVip: totalCleans >= 5,
      };
    }),

  searchCleaners: opsChatProcedure
    .input(z.object({ query: z.string().min(1).max(80) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return { cleaners: [] };
      const q = `%${input.query.trim()}%`;
      const rows = await db
        .select({
          id: cleanerProfiles.id,
          name: cleanerProfiles.name,
          phone: cleanerProfiles.phone,
          email: cleanerProfiles.email,
          isActive: cleanerProfiles.isActive,
        })
        .from(cleanerProfiles)
        .where(like(cleanerProfiles.name, q))
        .limit(8);
      return {
        cleaners: rows
          .filter(r => r.phone)
          .map(r => ({
            cleanerProfileId: r.id,
            name: r.name,
            phone: r.phone!,
            email: r.email ?? null,
            isActive: r.isActive === 1,
          })),
      };
    }),

  /**
   * draftReply — generates a suggested reply using the CS gold-standard system prompt.
   * Takes the last inbound message as context and returns a ready-to-send draft.
   * Used by the SMS and Email composers when opened from sidebar panels or @mention chips.
   */
  draftReply: opsChatProcedure
    .input(z.object({
      customerName: z.string().min(1).max(100),
      lastMessage: z.string().min(1).max(2000),
      channel: z.enum(["sms", "email"]),
      subject: z.string().optional(), // email subject for context
    }))
    .mutation(async ({ input }) => {
      const { invokeLLM } = await import("./_core/llm");
      const csSystemPrompt = buildSystemPrompt();
      const channelNote = input.channel === "email"
        ? "Write a professional but warm email reply (not SMS). Keep it concise and human."
        : "Write the exact SMS reply the agent should send. Keep it SMS-length and conversational.";

      const systemPrompt = `${csSystemPrompt}

=== CHANNEL ===
${channelNote}

Rules:
- Return ONLY the reply text. No subject line, no preamble, no explanation.
- Use the customer's first name naturally near the start.
- Never invent information not present in the conversation.
- End with a clear next step or resolution.`;

      const firstName = input.customerName.trim().split(/\s+/)[0];
      const userPrompt = [
        `Customer's first name: ${firstName}`,
        `Customer's last message: "${input.lastMessage}"`,
        input.subject ? `Email subject: ${input.subject}` : "",
        `Write the best reply to send right now.`,
      ].filter(Boolean).join("\n");

      const result = await invokeLLM({
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      });

      const draft = ((result.choices[0].message.content as string) ?? "").trim();
      return { draft };
    }),

  transformMessage: opsChatProcedure
    .input(z.object({
      text: z.string().min(1).max(1000),
      customerName: z.string().min(1).max(100),
      instruction: z.string().min(1).max(500),
      context: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { invokeLLM } = await import("./_core/llm");
      const csSystemPrompt = buildSystemPrompt();
      const systemPrompt = `${csSystemPrompt}

=== TRANSFORMATION INSTRUCTION ===
${input.instruction}

Rules that ALWAYS apply regardless of instruction:
- Preserve all names, addresses, dates, times, prices, URLs, and phone numbers exactly as written.
- Return ONLY the transformed message. No explanation, no preamble, no quotes around the output.
- If the instruction is a translation, translate the entire message including any emoji or formatting.
- Never invent new information not present in the original message.`;

      const userPrompt = `Customer name: ${input.customerName}${input.context ? `\nContext: ${input.context}` : ""}\nMessage to transform:\n${input.text}`;

      const result = await invokeLLM({
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      });

      const transformed = ((result.choices[0].message.content as string) ?? "").trim();
      return { message: transformed };
    }),

  // ── Issue Engine (Phase 1) ─────────────────────────────────────────────────

  /**
   * Create a new issue manually.
   */
  createIssue: opsChatProcedure
    .input(z.object({
      title: z.string().min(1).max(255),
      issueType: z.enum(["late_team","refund_request","angry_customer","no_show","access_problem","payment_problem","reschedule_needed","broken_item","manager_review","internal_task","other"]),
      severity: z.enum(["critical","high","medium","low"]).default("medium"),
      notes: z.string().optional(),
      ownerName: z.string().optional(),
      waitingOn: z.string().optional(),
      relatedSessionId: z.number().int().optional(),
      relatedJobId: z.number().int().optional(),
      createdByName: z.string().min(1),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const now = Date.now();
      const [result] = await db.insert(issueEngineTable).values({
        title: input.title,
        issueType: input.issueType,
        severity: input.severity,
        status: "open",
        notes: input.notes ?? null,
        ownerName: input.ownerName ?? null,
        waitingOn: input.waitingOn ?? null,
        relatedSessionId: input.relatedSessionId ?? null,
        relatedJobId: input.relatedJobId ?? null,
        createdByName: input.createdByName,
        lastActivityAt: now,
      });
      const issueId = (result as any).insertId as number;
      // Write first timeline event
      await db.insert(issueEngineTimeline).values({
        issueId,
        event: `Issue created by ${input.createdByName}`,
        actor: input.createdByName,
      });
      // Post a system card to the command channel so the issue appears in the chat thread
      const issueTypeMeta: Record<string, string> = {
        late_team: "Team Late", refund_request: "Refund", angry_customer: "Angry Client",
        no_show: "No Show", access_problem: "Access", payment_problem: "Payment",
        reschedule_needed: "Reschedule", broken_item: "Supplies",
        manager_review: "Manager Review", internal_task: "Internal Task", other: "Other",
      };
      const typeLabel = issueTypeMeta[input.issueType] ?? input.issueType;
      await db.insert(opsChatMessages).values({
        channel: "command",
        cleanerJobId: null,
        authorName: input.createdByName,
        authorRole: "system",
        body: input.title,
        quickAction: "issue_engine_created",
        metadata: JSON.stringify({
          issueId,
          issueTitle: input.title,
          issueType: input.issueType,
          typeLabel,
          severity: input.severity,
          notes: input.notes ?? null,
          createdByName: input.createdByName,
        }),
        mediaUrl: null,
        replyToId: null,
        replyToBody: null,
        replyToAuthor: null,
        threadParentId: null,
      });
      return { id: issueId };
    }),

  /**
   * List all issues (optionally filter by status).
   */
  listIssues: opsChatProcedure
    .input(z.object({
      status: z.enum(["open","waiting","resolved","all"]).default("open"),
      limit: z.number().int().min(1).max(200).default(100),
    }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const rows = await db
        .select()
        .from(issueEngineTable)
        .where(input.status === "all" ? undefined : eq(issueEngineTable.status, input.status as any))
        .orderBy(desc(issueEngineTable.lastActivityAt))
        .limit(input.limit);
      return rows;
    }),

  /**
   * Count open issues (for the 🔥 pill).
   */
  countOpenIssues: opsChatProcedure
    .query(async () => {
      const db = await getDb();
      if (!db) return { count: 0, latestTitle: null, latestType: null };
      const [countRow] = await db
        .select({ count: sql<number>`count(*)` })
        .from(issueEngineTable)
        .where(ne(issueEngineTable.status, "resolved"));
      const count = Number(countRow?.count ?? 0);
      if (count === 0) return { count: 0, latestTitle: null, latestType: null };
      const [latest] = await db
        .select({ title: issueEngineTable.title, issueType: issueEngineTable.issueType })
        .from(issueEngineTable)
        .where(ne(issueEngineTable.status, "resolved"))
        .orderBy(desc(issueEngineTable.lastActivityAt))
        .limit(1);
      return { count, latestTitle: latest?.title ?? null, latestType: latest?.issueType ?? null };
    }),

  /**
   * Get a single issue with its timeline.
   */
  getIssue: opsChatProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return null;
      const [issue] = await db
        .select()
        .from(issueEngineTable)
        .where(eq(issueEngineTable.id, input.id))
        .limit(1);
      if (!issue) return null;
      const timeline = await db
        .select()
        .from(issueEngineTimeline)
        .where(eq(issueEngineTimeline.issueId, input.id))
        .orderBy(issueEngineTimeline.createdAt);
      return { ...issue, timeline };
    }),

  /**
   * Update issue fields (owner, waitingOn, notes, severity).
   */
  updateIssue: opsChatProcedure
    .input(z.object({
      id: z.number().int().positive(),
      ownerName: z.string().nullable().optional(),
      waitingOn: z.string().nullable().optional(),
      notes: z.string().optional(),
      severity: z.enum(["critical","high","medium","low"]).optional(),
      actorName: z.string().min(1),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const now = Date.now();
      const updates: Record<string, unknown> = { lastActivityAt: now };
      if (input.ownerName !== undefined) updates.ownerName = input.ownerName;
      if (input.waitingOn !== undefined) updates.waitingOn = input.waitingOn;
      if (input.notes !== undefined) updates.notes = input.notes;
      if (input.severity !== undefined) updates.severity = input.severity;
      await db.update(issueEngineTable).set(updates).where(eq(issueEngineTable.id, input.id));
      const changes = Object.keys(updates).filter(k => k !== "lastActivityAt").join(", ");
      if (changes) {
        await db.insert(issueEngineTimeline).values({
          issueId: input.id,
          event: `Updated: ${changes}`,
          actor: input.actorName,
        });
      }
      return { ok: true };
    }),

  /**
   * Resolve an issue.
   */
  resolveIssueEngine: opsChatProcedure
    .input(z.object({
      id: z.number().int().positive(),
      actorName: z.string().min(1),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const now = Date.now();
      await db.update(issueEngineTable)
        .set({ status: "resolved", resolvedAt: now, lastActivityAt: now })
        .where(eq(issueEngineTable.id, input.id));
      await db.insert(issueEngineTimeline).values({
        issueId: input.id,
        event: `Resolved by ${input.actorName}`,
        actor: input.actorName,
      });
      return { ok: true };
    }),

  /**
   * Reopen a resolved issue.
   */
  reopenIssue: opsChatProcedure
    .input(z.object({
      id: z.number().int().positive(),
      actorName: z.string().min(1),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const now = Date.now();
      await db.update(issueEngineTable)
        .set({ status: "open", resolvedAt: null, lastActivityAt: now })
        .where(eq(issueEngineTable.id, input.id));
      await db.insert(issueEngineTimeline).values({
        issueId: input.id,
        event: `Reopened by ${input.actorName}`,
        actor: input.actorName,
      });
      return { ok: true };
    }),

  /**
   * Add a manual timeline event (comment/note).
   */
  addIssueTimelineEvent: opsChatProcedure
    .input(z.object({
      issueId: z.number().int().positive(),
      event: z.string().min(1).max(512),
      actor: z.string().min(1),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.insert(issueEngineTimeline).values({
        issueId: input.issueId,
        event: input.event,
        actor: input.actor,
      });
      await db.update(issueEngineTable)
        .set({ lastActivityAt: Date.now() })
        .where(eq(issueEngineTable.id, input.issueId));
            return { ok: true };
    }),

  // ── Issue counts by assignee ───────────────────────────────────────────────
  /**
   * Count active (open + not waiting) issues per assignee for header badges.
   */
  getIssueCountsByAssignee: opsChatProcedure
    .query(async () => {
      const db = await getDb();
      if (!db) return [];
      const rows = await db
        .select({
          ownerName: issueEngineTable.ownerName,
          count: sql<number>`count(*)`,
        })
        .from(issueEngineTable)
        .where(
          and(
            eq(issueEngineTable.status, "open"),
            isNull(issueEngineTable.waitingOn),
            isNotNull(issueEngineTable.ownerName),
          )
        )
        .groupBy(issueEngineTable.ownerName);
      return rows.map(r => ({ ownerName: r.ownerName!, count: Number(r.count) }));
    }),

  // ── Kudos ─────────────────────────────────────────────────────────────────
  /**
   * Post a kudos card to the command channel.
   */
  postKudos: opsChatProcedure
    .input(z.object({
      recipientName: z.string().min(1).max(255),
      recipientPhotoUrl: z.string().url().nullable().optional(),
      tag: z.enum(["nice_save","great_recovery","above_and_beyond","team_player","great_communication","other"]),
      message: z.string().min(1).max(500),
      fromName: z.string().min(1),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const tagLabels: Record<string, string> = {
        nice_save: "Nice Save",
        great_recovery: "Great Recovery",
        above_and_beyond: "Above & Beyond",
        team_player: "Team Player",
        great_communication: "Great Communication",
        other: "Kudos",
      };
      const tagLabel = tagLabels[input.tag] ?? "Kudos";
      await db.insert(opsChatMessages).values({
        channel: "command",
        cleanerJobId: null,
        authorName: input.fromName,
        authorRole: "system",
        body: `${input.recipientName} — ${tagLabel}`,
        quickAction: "kudos_card",
        metadata: JSON.stringify({
          recipientName: input.recipientName,
          recipientPhotoUrl: input.recipientPhotoUrl ?? null,
          tag: input.tag,
          tagLabel,
          message: input.message,
          fromName: input.fromName,
        }),
        mediaUrl: null,
        replyToId: null,
        replyToBody: null,
        replyToAuthor: null,
        threadParentId: null,
      });
      // Broadcast so all connected agents see the new kudos card immediately via SSE
      broadcastOpsUpdate("new_message", { channel: "command" });
      return { ok: true };
    }),

  /**
   * sendClientSmsFromCommand — send an SMS to a client from the Command Chat @-mention SMS mode.
   * Fires the SMS via OpenPhone CS number, posts a sms_to_client card in the command channel,
   * and broadcasts SSE so all agents see it immediately.
   */
  sendClientSmsFromCommand: opsChatProcedure
    .input(z.object({
      phone: z.string().min(7),
      customerName: z.string().min(1),
      body: z.string().min(1).max(1600),
      agentName: z.string().min(1),
    }))
    .mutation(async ({ input }) => {
      const digits = input.phone.replace(/\D/g, "");
      const e164 = digits.startsWith("1") ? `+${digits}` : `+1${digits}`;
      const smsResult = await sendSms({ to: e164, content: input.body, fromNumberId: ENV.openPhoneCsNumberId || undefined });
      const db = await getDb();
      await db.insert(opsChatMessages).values({
        cleanerJobId: null,
        channel: "command",
        authorName: input.agentName,
        authorRole: "office",
        body: input.body,
        mediaUrl: null,
        quickAction: "sms_to_client",
        metadata: JSON.stringify({
          customerName: input.customerName,
          phone: e164,
          agentName: input.agentName,
          sentAt: Date.now(),
        }),
        replyToId: null,
        replyToBody: null,
        replyToAuthor: null,
        threadParentId: null,
      });
      // Append to CS inbox so the message is visible in the conversation thread
      if (smsResult.success && db) {
        appendCsOutboundMessage({
          db: db as any,
          recipientPhone: e164,
          recipientName: input.customerName,
          message: input.body,
          senderName: input.agentName,
          openPhoneMessageId: smsResult.messageId,
        }).catch(console.error);
      }
      broadcastOpsUpdate("new_message", { channel: "command" });
      return { ok: true };
    }),

  /**
   * postAsMadison — inserts a Madison-authored recommendation or result card
   * into the Command Chat channel.
   *
   * Phase 1: called manually from the AI Concierge "Post to Command Chat" button.
   * Phase 2+: callable from background jobs / heartbeat cron.
   */
  postAsMadison: opsChatProcedure
    .input(
      z.object({
        body: z.string().min(1).max(2000),
        variant: z.enum(["recommendation", "result"]).default("recommendation"),
        action: z.string().max(64).nullable().optional(),
        buttonLabel: z.string().max(128).nullable().optional(),
        chainCommand: z.string().max(500).nullable().optional(),
        stats: z
          .array(
            z.object({
              icon: z.string().max(16),
              label: z.string().max(64),
              value: z.string().max(64),
              color: z.string().max(32).optional(),
            })
          )
          .optional(),
        parentMessageId: z.number().int().positive().nullable().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const metadata = JSON.stringify({
        variant: input.variant,
        action: input.action ?? null,
        buttonLabel: input.buttonLabel ?? null,
        chainCommand: input.chainCommand ?? null,
        stats: input.stats ?? [],
        dismissed: false,
        executedBy: null,
        parentMessageId: input.parentMessageId ?? null,
      });
      const [insertResult] = await db.insert(opsChatMessages).values({
        cleanerJobId: null,
        channel: "command",
        authorName: "Madison",
        authorRole: "system",
        body: input.body,
        mediaUrl: null,
        quickAction: "madison_post",
        metadata,
        replyToId: null,
        replyToBody: null,
        replyToAuthor: null,
        threadParentId: null,
      });
      const messageId = (insertResult as any).insertId as number;
      broadcastOpsUpdate("new_message", { channel: "command" });
      return { ok: true, messageId };
    }),

  /**
   * postPaymentLinkResult — posts a persistent payment-link-sent result card to the command feed.
   * Called by the client after sendPaymentLinkSms succeeds.
   */
  postPaymentLinkResult: opsChatProcedure
    .input(
      z.object({
        recipientName: z.string().max(128),
        recipientPhone: z.string().max(32),
        smsText: z.string().max(2000),
        paymentLinkUrl: z.string().max(2000),
        sentTime: z.string().max(32),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const metadata = JSON.stringify({
        recipientName: input.recipientName,
        recipientPhone: input.recipientPhone,
        smsText: input.smsText,
        paymentLinkUrl: input.paymentLinkUrl,
        sentTime: input.sentTime,
      });
      const [insertResult] = await db.insert(opsChatMessages).values({
        cleanerJobId: null,
        channel: "command",
        authorName: "Madison",
        authorRole: "system",
        body: `Payment link sent to ${input.recipientName}`,
        mediaUrl: null,
        quickAction: "madison_payment_result",
        metadata,
        replyToId: null,
        replyToBody: null,
        replyToAuthor: null,
        threadParentId: null,
      });
      const messageId = (insertResult as any).insertId as number;
      broadcastOpsUpdate("new_message", { channel: "command" });
      return { ok: true, messageId };
    }),

  /**
   * postSmsResult — posts a persistent SMS-sent result card to the command feed.
   * Called by the client after sendBulkSms succeeds via @madison text command.
   */
  postSmsResult: opsChatProcedure
    .input(
      z.object({
        recipientName: z.string().max(128),
        recipientPhone: z.string().max(32),
        smsText: z.string().max(2000),
        sentTime: z.string().max(32),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const metadata = JSON.stringify({
        recipientName: input.recipientName,
        recipientPhone: input.recipientPhone,
        smsText: input.smsText,
        sentTime: input.sentTime,
      });
      const [insertResult] = await db.insert(opsChatMessages).values({
        cleanerJobId: null,
        channel: "command",
        authorName: "Madison",
        authorRole: "system",
        body: `SMS sent to ${input.recipientName}`,
        mediaUrl: null,
        quickAction: "madison_sms_result",
        metadata,
        replyToId: null,
        replyToBody: null,
        replyToAuthor: null,
        threadParentId: null,
      });
      const messageId = (insertResult as any).insertId as number;
      broadcastOpsUpdate("new_message", { channel: "command" });
      return { ok: true, messageId };
    }),

  /**
   * postCallResult — posts a persistent call-completed result card to the command feed.
   * Called by the client after callMatrix.pollCall resolves via @madison call command.
   */
  postCallResult: opsChatProcedure
    .input(
      z.object({
        channelId: z.string().max(64).optional(),
        recipientName: z.string().max(128),
        recipientPhone: z.string().max(32),
        summary: z.string().max(2000).optional(),
        transcript: z.string().max(20000).optional(),
        recordingUrl: z.string().max(2048).optional(),
        durationSeconds: z.number().int().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const sentTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const metadata = JSON.stringify({
        recipientName: input.recipientName,
        recipientPhone: input.recipientPhone,
        summary: input.summary ?? null,
        transcript: input.transcript ?? null,
        recordingUrl: input.recordingUrl ?? null,
        durationSeconds: input.durationSeconds ?? null,
        sentTime,
      });
      const [insertResult] = await db.insert(opsChatMessages).values({
        cleanerJobId: null,
        channel: "command",
        authorName: "Madison",
        authorRole: "system",
        body: `Call completed with ${input.recipientName}`,
        mediaUrl: null,
        quickAction: "madison_call_result",
        metadata,
        replyToId: null,
        replyToBody: null,
        replyToAuthor: null,
        threadParentId: null,
      });
      const messageId = (insertResult as any).insertId as number;
      broadcastOpsUpdate("new_message", { channel: "command" });
      return { ok: true, messageId };
    }),

  /**
   * postEmailResult — posts a persistent email-sent result card to the command feed.
   * Called by the client after gmail.composeNew succeeds via @madison email command.
   */
  postEmailResult: opsChatProcedure
    .input(
      z.object({
        recipientName: z.string().max(128),
        recipientEmail: z.string().max(320),
        subject: z.string().max(500),
        sentTime: z.string().max(32),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const metadata = JSON.stringify({
        recipientName: input.recipientName,
        recipientEmail: input.recipientEmail,
        subject: input.subject,
        sentTime: input.sentTime,
      });
      const [insertResult] = await db.insert(opsChatMessages).values({
        cleanerJobId: null,
        channel: "command",
        authorName: "Madison",
        authorRole: "system",
        body: `Email sent to ${input.recipientName}`,
        mediaUrl: null,
        quickAction: "madison_email_result",
        metadata,
        replyToId: null,
        replyToBody: null,
        replyToAuthor: null,
        threadParentId: null,
      });
      const messageId = (insertResult as any).insertId as number;
      broadcastOpsUpdate("new_message", { channel: "command" });
      return { ok: true, messageId };
    }),
  /**
   * postInvoiceResult — posts a persistent invoice-generated result card to the command feed.
   * Called by the client after invoice.generateInvoice succeeds via @madison invoice command.
   */
  postInvoiceResult: opsChatProcedure
    .input(
      z.object({
        customerName: z.string().max(128),
        invoiceNumber: z.number().int(),
        totalCents: z.number().int(),
        serviceDate: z.string().max(64),
        pdfUrl: z.string().max(1000),
        emailSentTo: z.string().max(320).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const metadata = JSON.stringify({
        customerName: input.customerName,
        invoiceNumber: input.invoiceNumber,
        totalCents: input.totalCents,
        serviceDate: input.serviceDate,
        pdfUrl: input.pdfUrl,
        emailSentTo: input.emailSentTo ?? null,
      });
      const [insertResult] = await db.insert(opsChatMessages).values({
        cleanerJobId: null,
        channel: "command",
        authorName: "Madison",
        authorRole: "system",
        body: `Invoice #${input.invoiceNumber} generated for ${input.customerName}`,
        mediaUrl: null,
        quickAction: "madison_invoice_result",
        metadata,
        replyToId: null,
        replyToBody: null,
        replyToAuthor: null,
        threadParentId: null,
      });
      const messageId = (insertResult as any).insertId as number;
      broadcastOpsUpdate("new_message", { channel: "command" });
      return { ok: true, messageId };
    }),
  /**
   * dismissMadisonPost — marks a recommendation card as dismissed ("Not right now").
   */
  dismissMadisonPost: opsChatProcedure
    .input(z.object({ messageId: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const rows = await db
        .select({ metadata: opsChatMessages.metadata })
        .from(opsChatMessages)
        .where(eq(opsChatMessages.id, input.messageId))
        .limit(1);
      if (!rows[0]) return { ok: false };
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(rows[0].metadata ?? "{}"); } catch { /* ignore */ }
      meta.dismissed = true;
      await db
        .update(opsChatMessages)
        .set({ metadata: JSON.stringify(meta) })
        .where(eq(opsChatMessages.id, input.messageId));
      broadcastOpsUpdate("new_message", { channel: "command" });
      return { ok: true };
    }),

  /**
   * markMadisonPostExecuted — records who confirmed the action on a recommendation card.
   */
  markMadisonPostExecuted: opsChatProcedure
    .input(
      z.object({
        messageId: z.number().int().positive(),
        executedBy: z.string().min(1).max(128),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const rows = await db
        .select({ metadata: opsChatMessages.metadata })
        .from(opsChatMessages)
        .where(eq(opsChatMessages.id, input.messageId))
        .limit(1);
      if (!rows[0]) return { ok: false };
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(rows[0].metadata ?? "{}"); } catch { /* ignore */ }
      meta.executedBy = input.executedBy;
      await db
        .update(opsChatMessages)
        .set({ metadata: JSON.stringify(meta) })
        .where(eq(opsChatMessages.id, input.messageId));
      return { ok: true };
    }),

  /**
   * generateAndPostAsMadison — calls the LLM to rewrite a raw AI result into
   * a human-sounding Madison team post with stats and a recommended action,
   * then inserts it into Command Chat.
   */
  generateAndPostAsMadison: opsChatProcedure
    .input(
      z.object({
        rawText: z.string().min(1).max(8000),
        resultType: z.string().max(64).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");

      const systemPrompt = `You are Madison, an AI operations manager for a home cleaning company.
Your job is to rewrite an AI result into a short, warm, human-sounding team post for the Command Chat channel.

Rules:
- Start with a friendly greeting like "Hey team 👋" or "Quick heads up 👀" or similar
- Summarize the key finding in 1-2 plain sentences. Use **bold** for important numbers or names.
- Extract up to 4 key stats as a stats array (e.g. customers affected, jobs, risk level, best time to act)
- Recommend ONE clear action if applicable (e.g. send payment links, notify customers, open readiness)
- Keep the tone warm but professional — like a smart colleague, not a robot
- Do NOT repeat the raw data verbatim — rewrite it naturally

Return ONLY valid JSON in this exact shape:
{
  "body": "Hey team 👋\n\nI noticed **4 customers** on tomorrow's schedule don't have a card on file yet.\nCollecting payment methods tonight will help us avoid headaches tomorrow.",
  "stats": [
    { "icon": "👥", "label": "Customers", "value": "4", "color": null },
    { "icon": "📅", "label": "Jobs affected", "value": "4", "color": null },
    { "icon": "⚠️", "label": "Risk", "value": "Medium", "color": "orange" },
    { "icon": "🕐", "label": "Best time to act", "value": "Tonight", "color": null }
  ],
  "action": "send_payment_links",
  "buttonLabel": "Send Payment Links",
  "chainCommand": "find customers without cards for today and send them payment links"
}

If no action is needed, set action, buttonLabel, and chainCommand to null.
Valid action values: "send_payment_links", "notify_customers", "open_readiness", null`;

      let parsed: {
        body: string;
        stats: Array<{ icon: string; label: string; value: string; color?: string }>;
        action: string | null;
        buttonLabel: string | null;
        chainCommand: string | null;
      };

      try {
        const llmResult = await invokeLLM({
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: `Result type: ${input.resultType ?? "general"}\n\nRaw result:\n${input.rawText}` },
          ],
          response_format: {
            type: "json_schema",
            json_schema: {
              name: "madison_post",
              strict: true,
              schema: {
                type: "object",
                properties: {
                  body: { type: "string" },
                  stats: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        icon: { type: "string" },
                        label: { type: "string" },
                        value: { type: "string" },
                        color: { type: ["string", "null"] },
                      },
                      required: ["icon", "label", "value", "color"],
                      additionalProperties: false,
                    },
                  },
                  action: { type: ["string", "null"] },
                  buttonLabel: { type: ["string", "null"] },
                  chainCommand: { type: ["string", "null"] },
                },
                required: ["body", "stats", "action", "buttonLabel", "chainCommand"],
                additionalProperties: false,
              },
            },
          },
        });
        const content = llmResult.choices?.[0]?.message?.content;
        parsed = typeof content === "string" ? JSON.parse(content) : content;
      } catch (llmErr) {
        console.error("[generateAndPostAsMadison] LLM/parse error, using fallback:", llmErr);
        // Fallback: wrap raw text in a proper greeting+body structure
        const truncated = input.rawText.slice(0, 1800);
        parsed = {
          body: `Quick update 📋\n\n${truncated}`,
          stats: [],
          action: null,
          buttonLabel: null,
          chainCommand: null,
        };
      }

      const metadata = JSON.stringify({
        variant: "recommendation",
        action: parsed.action,
        buttonLabel: parsed.buttonLabel,
        chainCommand: parsed.chainCommand,
        stats: parsed.stats,
        dismissed: false,
        executedBy: null,
        parentMessageId: null,
      });

      const [insertResult] = await db.insert(opsChatMessages).values({
        cleanerJobId: null,
        channel: "command",
        authorName: "Madison",
        authorRole: "system",
        body: parsed.body,
        mediaUrl: null,
        quickAction: "madison_post",
        metadata,
        replyToId: null,
        replyToBody: null,
        replyToAuthor: null,
        threadParentId: null,
      });

      const messageId = (insertResult as any).insertId as number;
      broadcastOpsUpdate("new_message", { channel: "command" });
      return { ok: true, messageId };
    }),

  // ── Madison SMS Draft procedures ──────────────────────────────────────────

  /**
   * Fetch a single madison_sms_draft record by draftId.
   * Called by MadisonSmsDraftCard to get the full draft details.
   */
  getSmsDraft: opsChatProcedure
    .input(z.object({ draftId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return null;
      const [draft] = await db
        .select()
        .from(madisonSmsDrafts)
        .where(eq(madisonSmsDrafts.id, input.draftId))
        .limit(1);
      return draft ?? null;
    }),

  /**
   * Fetch the last N messages from the conversation session linked to a draft.
   * Returns messages in chronological order (oldest first).
   * Each message: { role: 'user'|'assistant', content: string, ts: number, senderName?: string }
   */
  getSmsDraftConversation: opsChatProcedure
    .input(z.object({ draftId: z.number().int().positive(), limit: z.number().int().min(1).max(20).default(5) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      // Fetch the draft to get sessionId
      const [draft] = await db
        .select({ sessionId: madisonSmsDrafts.sessionId })
        .from(madisonSmsDrafts)
        .where(eq(madisonSmsDrafts.id, input.draftId))
        .limit(1);
      if (!draft) return [];
      // Fetch the conversation session
      const [session] = await db
        .select({ messageHistory: conversationSessions.messageHistory })
        .from(conversationSessions)
        .where(eq(conversationSessions.id, draft.sessionId))
        .limit(1);
      if (!session) return [];
      let history: Array<{ role: string; content: string; ts?: number; senderName?: string }> = [];
      try {
        const parsed = JSON.parse((session.messageHistory as string) ?? "[]");
        if (Array.isArray(parsed)) history = parsed;
      } catch { /* ignore */ }
      // Return last N messages in chronological order
      return history.slice(-input.limit).map(m => ({
        role: m.role as "user" | "assistant",
        content: typeof m.content === "string" ? m.content : String(m.content ?? ""),
        ts: m.ts ?? 0,
        senderName: m.senderName ?? undefined,
      }));
    }),
  /** Read-only conversation history for a green-dot session awaiting Madison draft creation. */
  getSessionConversation: opsChatProcedure
    .input(z.object({ sessionId: z.number().int().positive(), limit: z.number().int().min(1).max(20).default(20) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const [session] = await db
        .select({ messageHistory: conversationSessions.messageHistory })
        .from(conversationSessions)
        .where(eq(conversationSessions.id, input.sessionId))
        .limit(1);
      if (!session) return [];
      let history: Array<{ role: string; content: string; ts?: number; senderName?: string }> = [];
      try { history = JSON.parse(session.messageHistory ?? "[]"); } catch { /* ignore malformed history */ }
      return history.slice(-input.limit).map(m => ({
        role: m.role as "user" | "assistant",
        content: typeof m.content === "string" ? m.content : String(m.content ?? ""),
        ts: m.ts ?? 0,
        senderName: m.senderName ?? undefined,
      }));
    }),

  /**
   * Approve a draft and send the SMS.
   * Atomic: transitions DRAFT_READY → SENDING → SENT.
   * If two agents click simultaneously, only one wins.
   */
  approveSmsDraft: opsChatProcedure
    .input(z.object({
      draftId: z.number().int().positive(),
      approvedText: z.string().min(1).max(1600),
      approvedBy: z.string(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) return { ok: false, reason: "no_db" };


      // Atomic transition: only succeed if status is still DRAFT_READY
      const [updateResult] = await db
        .update(madisonSmsDrafts)
        .set({ status: "SENDING", approvedText: input.approvedText, approvedBy: input.approvedBy, approvedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(madisonSmsDrafts.id, input.draftId), eq(madisonSmsDrafts.status, "DRAFT_READY")));

      const affected = (updateResult as any).affectedRows ?? 0;
      if (affected === 0) {
        // Another agent already claimed it
        const [existing] = await db.select({ status: madisonSmsDrafts.status }).from(madisonSmsDrafts).where(eq(madisonSmsDrafts.id, input.draftId)).limit(1);
        return { ok: false, reason: existing?.status === "SENT" ? "already_sent" : "already_sending" };
      }

      // Fetch the draft to get fromPhone
      const [draft] = await db.select().from(madisonSmsDrafts).where(eq(madisonSmsDrafts.id, input.draftId)).limit(1);
      if (!draft) return { ok: false, reason: "not_found" };

      try {
        if (draft.generatedDraft !== null && input.approvedText !== draft.generatedDraft) {
          await db.insert(madisonSmsDraftEdits).values({
            draftId: draft.id,
            originalText: draft.generatedDraft,
            editedText: input.approvedText,
            editedBy: input.approvedBy,
            editedAt: new Date(),
          });
        }
        // Send via CS phone number
        const result = await sendSms({
          to: draft.fromPhone,
          content: input.approvedText,
          fromNumberId: ENV.openPhoneCsNumberId || undefined,
        });
        const outboundId = result.messageId ?? null;
        await db.update(madisonSmsDrafts)
          .set({ status: "SENT", outboundOpenPhoneId: outboundId, sentAt: new Date(), updatedAt: new Date() })
          .where(eq(madisonSmsDrafts.id, input.draftId));
        await deactivateOpsSmsCard(input.draftId);
        broadcastOpsUpdate("sms_draft_sent", { draftId: input.draftId });
        return { ok: true };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        await db.update(madisonSmsDrafts)
          .set({ status: "FAILED", errorStage: "SEND", errorCode: "send_failed", errorMessage: msg, updatedAt: new Date() })
          .where(eq(madisonSmsDrafts.id, input.draftId));
        return { ok: false, reason: "send_failed" };
      }
    }),

  /**
   * Dismiss a draft without sending.
   */
  dismissSmsDraft: opsChatProcedure
    .input(z.object({
      draftId: z.number().int().positive().optional(),
      sessionId: z.number().int().positive().optional(),
      inboundMessageId: z.string().nullable().optional(),
      inboundTimestamp: z.number().int().positive().nullable().optional(),
      inboundText: z.string().optional(),
      dismissedBy: z.string(),
    }).refine(input => input.draftId || input.sessionId, { message: "draftId or sessionId is required" }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) return { ok: false, reason: "no_db" };
      if (input.draftId) {
        await db.update(madisonSmsDrafts)
          .set({ status: "DISMISSED", dismissedBy: input.dismissedBy, dismissedAt: new Date(), updatedAt: new Date() })
          .where(eq(madisonSmsDrafts.id, input.draftId));
        await deleteOpsSmsCard(input.draftId);
      }
      if (input.sessionId) {
        await db.insert(opsChatMessages).values({
          channel: null,
          authorName: input.dismissedBy,
          authorRole: "system",
          body: "Madison SMS turn dismissed",
          quickAction: "madison_sms_dismissed",
          metadata: JSON.stringify({
            sessionId: input.sessionId,
            inboundMessageId: input.inboundMessageId ?? null,
            inboundTimestamp: input.inboundTimestamp ?? null,
            inboundText: input.inboundText ?? null,
            dismissedBy: input.dismissedBy,
            dismissedAt: new Date().toISOString(),
          }),
          sessionId: input.sessionId,
          lastActivityAt: Date.now(),
          cardStatus: "dismissed",
          activeDedupKey: null,
        });
      }
      broadcastOpsUpdate("sms_draft_dismissed", { draftId: input.draftId ?? null, sessionId: input.sessionId ?? null });
      return { ok: true };
    }),

  /**
   * Dismiss an unanswered_alarm card immediately after the agent acts on it
   * (either sends a reply or marks "no reply needed").
   * Writes audit fields into the card metadata before dismissing so the
   * action is traceable without a separate table.
   */
  dismissAlarmCard: opsChatProcedure
    .input(z.object({
      msgId: z.number().int().positive(),
      handledReason: z.enum(["replied", "no_reply_needed"]),
    }))
    .mutation(async ({ input, ctx }) => {
      const handledBy = ctx.opsCaller.name;
      const db = await getDb();
      if (!db) return { ok: false, reason: "no_db" };
      const rows = await db
        .select({ metadata: opsChatMessages.metadata })
        .from(opsChatMessages)
        .where(eq(opsChatMessages.id, input.msgId))
        .limit(1);
      if (!rows.length) return { ok: false, reason: "not_found" };
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(rows[0].metadata ?? "{}"); } catch { /* ignore */ }
      const updatedMeta = JSON.stringify({
        ...meta,
        handledBy: handledBy,
        handledAt: new Date().toISOString(),
        handledReason: input.handledReason,
      });
      await db
        .update(opsChatMessages)
        .set({ cardStatus: "dismissed", activeDedupKey: null, metadata: updatedMeta })
        .where(and(
          eq(opsChatMessages.id, input.msgId),
          eq(opsChatMessages.cardStatus, "active"),
        ));
      // Note: lastMessageRole is intentionally NOT changed here.
      // "No reply needed" means the agent reviewed this specific inbound message
      // and decided no response was required — it does NOT mean an outbound message was sent.
      // Suppression is handled by the cron checking for a dismissed alarm with
      // matching (metadata.sessionId, metadata.lastCustomerMessageTs) in the dismissed card.
      // When the customer sends a new message, lastCustomerMessageTs changes and a fresh alarm fires.
      broadcastOpsUpdate("alarm_card_dismissed", { msgId: input.msgId });
      broadcastOpsUpdate("lead_update");
      return { ok: true };
    }),
  /**
   * Mark a madison_call_summary card as acted on (called or texted).
   * Stores actedBy, actedAction, actedAt in the message metadata so all
   * connected clients see the locked state and don't double-act.
   */
  markCallCardActed: opsChatProcedure
    .input(z.object({
      msgId: z.number().int().positive(),
      action: z.enum(["call", "text", "dismiss"]),
      actedBy: z.string(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) return { ok: false, reason: "no_db" };
      // Read current metadata, merge in acted fields
      const rows = await db.select({ metadata: opsChatMessages.metadata })
        .from(opsChatMessages)
        .where(eq(opsChatMessages.id, input.msgId))
        .limit(1);
      if (!rows.length) return { ok: false, reason: "not_found" };
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(rows[0].metadata ?? "{}"); } catch { /* ignore */ }
      // Only lock if not already acted on (first-writer wins)
      if (meta.actedBy) return { ok: true, alreadyActed: true, actedBy: meta.actedBy, actedAction: meta.actedAction };
      meta.actedBy = input.actedBy;
      meta.actedAction = input.action;
      meta.actedAt = new Date().toISOString();
      await db.update(opsChatMessages)
        .set({ metadata: JSON.stringify(meta) })
        .where(eq(opsChatMessages.id, input.msgId));
      broadcastOpsUpdate("call_card_acted", { msgId: input.msgId, actedBy: input.actedBy, actedAction: input.action });
      return { ok: true };
    }),
  /**
   * Retry a FAILED draft from scratch.
   */
  retrySmsDraft: opsChatProcedure
    .input(z.object({ draftId: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      return retrySmsDraft(input.draftId);
    }),

  // ── Email draft procedures (mirrors SMS draft procedures exactly) ─────────

  /**
   * Fetch a single email draft by ID.
   */
  getEmailDraft: opsChatProcedure
    .input(z.object({ draftId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return null;
      const [draft] = await db
        .select()
        .from(madisonEmailDrafts)
        .where(eq(madisonEmailDrafts.id, input.draftId))
        .limit(1);
      return draft ?? null;
    }),

  /**
   * Fetch the active DRAFT_READY Madison email draft for a given threadId.
   * Used by the email detail composer to show the AI draft banner.
   */
  getEmailDraftByThreadId: opsChatProcedure
    .input(z.object({ threadId: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return null;
      const [draft] = await db
        .select({
          id: madisonEmailDrafts.id,
          threadId: madisonEmailDrafts.threadId,
          generatedDraft: madisonEmailDrafts.generatedDraft,
          intentSummary: madisonEmailDrafts.intentSummary,
          observations: madisonEmailDrafts.observations,
          status: madisonEmailDrafts.status,
        })
        .from(madisonEmailDrafts)
        .where(and(
          eq(madisonEmailDrafts.threadId, input.threadId),
          eq(madisonEmailDrafts.status, "DRAFT_READY"),
        ))
        .limit(1);
      return draft ?? null;
    }),

  /**
   * Approve an email draft and send it via Gmail reply.
   * Atomic: transitions DRAFT_READY → SENDING → SENT.
   */
  approveEmailDraft: opsChatProcedure
    .input(z.object({
      draftId: z.number().int().positive(),
      approvedText: z.string().min(1),
      approvedBy: z.string(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) return { ok: false, reason: "no_db" };

      const [replyCandidate] = await db.select({ threadId: madisonEmailDrafts.threadId, status: madisonEmailDrafts.status })
        .from(madisonEmailDrafts).where(eq(madisonEmailDrafts.id, input.draftId)).limit(1);
      if (replyCandidate?.status === "DRAFT_READY") {
        const { arbitrateCustomerEmailHumanReply } = await import("./instinct/claudeCustomerEmailGuards");
        await arbitrateCustomerEmailHumanReply(replyCandidate.threadId);
      }
      // Atomic transition: only succeed if status is still DRAFT_READY
      const [updateResult] = await db
        .update(madisonEmailDrafts)
        .set({ status: "SENDING", approvedText: input.approvedText, approvedBy: input.approvedBy, approvedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(madisonEmailDrafts.id, input.draftId), eq(madisonEmailDrafts.status, "DRAFT_READY")));

      const affected = (updateResult as any).affectedRows ?? 0;
      if (affected === 0) {
        const [existing] = await db.select({ status: madisonEmailDrafts.status }).from(madisonEmailDrafts).where(eq(madisonEmailDrafts.id, input.draftId)).limit(1);
        return { ok: false, reason: existing?.status === "SENT" ? "already_sent" : "already_sending" };
      }

      const [draft] = await db.select().from(madisonEmailDrafts).where(eq(madisonEmailDrafts.id, input.draftId)).limit(1);
      if (!draft) return { ok: false, reason: "not_found" };

      try {
        const resolvedTo = draft.replyToEmail ?? draft.fromEmail;
        console.log(`[email-draft] approve draftId=${input.draftId} fromEmail=${draft.fromEmail} replyToEmail=${draft.replyToEmail ?? 'none'} resolvedTo=${resolvedTo}`);
        const result = await sendGmailReply({
          threadId: draft.threadId,
          to: resolvedTo,
          subject: draft.subject ? `Re: ${draft.subject}` : "Re: Your message",
          bodyHtml: input.approvedText.replace(/\n/g, "<br>"),
          inReplyToMessageId: draft.inboundMessageId,
        });
        const outboundId = (result as any)?.messageId ?? null;
        await db.update(madisonEmailDrafts)
          .set({ status: "SENT", outboundMessageId: outboundId, sentAt: new Date(), updatedAt: new Date() })
          .where(eq(madisonEmailDrafts.id, input.draftId));
        broadcastOpsUpdate("email_draft_sent", { draftId: input.draftId });
        return { ok: true };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        await db.update(madisonEmailDrafts)
          .set({ status: "FAILED", errorStage: "SEND", errorCode: "send_failed", errorMessage: msg, updatedAt: new Date() })
          .where(eq(madisonEmailDrafts.id, input.draftId));
        return { ok: false, reason: "send_failed" };
      }
    }),

  /**
   * Dismiss an email draft without sending.
   */
  dismissEmailDraft: opsChatProcedure
    .input(z.object({
      draftId: z.number().int().positive(),
      dismissedBy: z.string(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) return { ok: false, reason: "no_db" };
      await db.update(madisonEmailDrafts)
        .set({ status: "DISMISSED", dismissedBy: input.dismissedBy, dismissedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(madisonEmailDrafts.id, input.draftId), eq(madisonEmailDrafts.status, "DRAFT_READY")));
      broadcastOpsUpdate("email_draft_dismissed", { draftId: input.draftId });
      return { ok: true };
    }),

  /**
   * listActiveEmailDraftCards — returns active Madison email draft work items for Inbox2 Email tab.
   * Same population as Command Chat email cards: excludes SENT and DISMISSED.
   * Returns structured fields from both opsChatMessages and madisonEmailDrafts.
   */
  listActiveEmailDraftCards: opsChatProcedure
    .query(async () => {
      const db = await getDb();
      if (!db) return [];
      const rows = await db
        .select({
          id: opsChatMessages.id,
          body: opsChatMessages.body,
          metadata: opsChatMessages.metadata,
          createdAt: opsChatMessages.createdAt,
          draftId: madisonEmailDrafts.id,
          threadId: madisonEmailDrafts.threadId,
          senderName: madisonEmailDrafts.senderName,
          fromEmail: madisonEmailDrafts.fromEmail,
          subject: madisonEmailDrafts.subject,
          status: madisonEmailDrafts.status,
        })
        .from(opsChatMessages)
        .innerJoin(
          madisonEmailDrafts,
          and(
            eq(
              sql`CAST(JSON_UNQUOTE(JSON_EXTRACT(${opsChatMessages.metadata}, '$.draftId')) AS UNSIGNED)`,
              madisonEmailDrafts.id
            ),
            notInArray(madisonEmailDrafts.status, ['SENT', 'DISMISSED'])
          )
        )
        .where(and(
          eq(opsChatMessages.channel, 'command'),
          eq(opsChatMessages.quickAction as any, 'madison_email_draft'),
          eq(opsChatMessages.cardStatus as any, 'active'),
          sql`JSON_VALID(${opsChatMessages.metadata}) = 1`
        ))
        .orderBy(desc(opsChatMessages.createdAt));
      return rows.map(r => ({
        id: r.id,
        body: r.body ?? "",
        metadata: r.metadata ?? null,
        createdAt: r.createdAt,
        draftId: r.draftId,
        threadId: r.threadId ?? "",
        senderName: r.senderName ?? null,
        fromEmail: r.fromEmail ?? "",
        subject: r.subject ?? "(no subject)",
        status: r.status,
      }));
    }),

  /**
  /**
   * listEmailInboxThreads — returns Gmail threads that have ever had a Madison email draft.
   * Used by Inbox2 Email tab for 4-column Kanban. No Gmail API calls — uses cached gmailThreadMeta.
   * Admission rule: EXISTS(madison_email_drafts.threadId). No isInInbox filter.
   */
  listEmailInboxThreads: opsChatProcedure
    .query(async () => {
      const db = await getDb();
      if (!db) return { threads: [], inboxEmail: null };
      const inboxEmail = await getInboxEmailAddress().catch(() => null);
      const rows = await db
        .select({
          threadId: gmailThreadMeta.threadId,
          senderName: gmailThreadMeta.senderName,
          senderEmail: gmailThreadMeta.senderEmail,
          subject: gmailThreadMeta.subject,
          snippet: gmailThreadMeta.snippet,
          lastMessageAt: gmailThreadMeta.lastMessageAt,
          messageCount: gmailThreadMeta.messageCount,
          isUnread: gmailThreadMeta.isUnread,
        })
        .from(gmailThreadMeta)
        .where(
          and(
            isNull(gmailThreadMeta.aiResolvedAt),
            sql`EXISTS (
              SELECT 1 FROM madison_email_drafts med
              WHERE med.threadId = ${gmailThreadMeta.threadId}
            )`
          )
        )
        .orderBy(desc(gmailThreadMeta.lastMessageAt));
      const latestRows = keepLatestEmailThreadPerSender(rows);
      return {
        threads: latestRows.map(r => ({
          threadId: r.threadId,
          senderName: r.senderName ?? null,
          senderEmail: r.senderEmail ?? null,
          subject: r.subject ?? "(no subject)",
          snippet: r.snippet ?? "",
          lastMessageAt: r.lastMessageAt ?? 0,
          messageCount: r.messageCount ?? 0,
          isUnread: r.isUnread === 1,
        })),
        inboxEmail,
      };
    }),

  /**
   * Count unresolved Madison cards:
   *   - madison_sms_draft: draft status is DRAFT_READY
   *   - madison_email_draft: draft status is DRAFT_READY
   *   - madison_call_summary: active + actedBy missing/null/empty
   * Used by the header Madison avatar button to show the correct count.
   */
  getUnresolvedMadisonCount: opsChatProcedure
    .query(async () => {
      const db = await getDb();
      if (!db) return { smsDraftCount: 0, callSummaryCount: 0, emailDraftCount: 0, total: 0, unresolvedDraftIds: [] as number[], unresolvedCallMsgIds: [] as number[], unresolvedEmailDraftIds: [] as number[] };
      const { smsCards, emailCards, callCards } = await getUnresolvedMadisonCards(db);
      return {
        smsDraftCount: smsCards.length,
        callSummaryCount: callCards.length,
        emailDraftCount: emailCards.length,
        total: smsCards.length + callCards.length + emailCards.length,
        unresolvedDraftIds: smsCards.map(m => m.id),
        unresolvedCallMsgIds: callCards.map(m => m.id),
        unresolvedEmailDraftIds: emailCards.map(m => m.id),
      };
    }),
  /**
   * getFocusCards — returns unresolved Madison cards plus direct received-SMS
   * work items from the same 500-row command channel window.
   * This guarantees badge count === Focus count at all times.
   */
  getFocusCards: opsChatProcedure
    .query(async () => {
      const db = await getDb();
      if (!db) return [];

      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

      // Step 1: fetch the same 500-row window as listChannelMessages for 'command'
      const msgs = await db
        .select()
        .from(opsChatMessages)
        .where(and(
          eq(opsChatMessages.channel, 'command'),
          or(
            gte(opsChatMessages.createdAt, thirtyDaysAgo),
            and(
              eq(opsChatMessages.quickAction, 'madison_sms_draft'),
              eq(opsChatMessages.cardStatus, 'active'),
              gte(opsChatMessages.lastActivityAt, thirtyDaysAgo.getTime()),
            ),
          ),
        ))
        .orderBy(
          desc(sql`CASE
            WHEN ${opsChatMessages.quickAction} = 'madison_sms_draft'
             AND ${opsChatMessages.cardStatus} = 'active'
            THEN COALESCE(${opsChatMessages.lastActivityAt}, UNIX_TIMESTAMP(${opsChatMessages.createdAt}) * 1000)
            ELSE UNIX_TIMESTAMP(${opsChatMessages.createdAt}) * 1000
          END`)
        )
        .limit(500);

      // Step 2: narrow to active AI Team work items. SMS visibility comes from
      // the canonical Madison draft card, created at pipeline entry.
      const madisonMsgs = msgs.filter(m =>
        m.cardStatus === 'active' &&
        (m.quickAction === 'madison_sms_draft' ||
         m.quickAction === 'madison_email_draft' ||
         m.quickAction === 'madison_call_summary')
      );

      // Step 3: apply the persisted draft-status filter.
      const smsCardDraftIds: number[] = [];
      for (const m of madisonMsgs.filter(m => m.quickAction === 'madison_sms_draft')) {
        try { const meta = JSON.parse(m.metadata ?? '{}'); if (meta.draftId) smsCardDraftIds.push(meta.draftId); } catch { /* ignore malformed metadata */ }
      }
      const completedSmsDraftIds = new Set<number>();
      if (smsCardDraftIds.length > 0) {
        const draftRows = await db
          .select({ id: madisonSmsDrafts.id, status: madisonSmsDrafts.status })
          .from(madisonSmsDrafts)
          .where(inArray(madisonSmsDrafts.id, smsCardDraftIds));
        for (const d of draftRows) {
          if (d.status === 'SENT' || d.status === 'DISMISSED' || d.status === 'DELIVERED') completedSmsDraftIds.add(d.id);
        }
      }
      // Email
      const emailCardDraftIds: number[] = [];
      for (const m of madisonMsgs.filter(m => m.quickAction === 'madison_email_draft')) {
        try { const meta = JSON.parse(m.metadata ?? '{}'); if (meta.draftId) emailCardDraftIds.push(meta.draftId); } catch { /* ignore */ }
      }
      const completedEmailDraftIds = new Set<number>();
      if (emailCardDraftIds.length > 0) {
        const emailDraftRows = await db
          .select({ id: madisonEmailDrafts.id, status: madisonEmailDrafts.status })
          .from(madisonEmailDrafts)
          .where(inArray(madisonEmailDrafts.id, emailCardDraftIds));
        for (const d of emailDraftRows) {
          if (d.status === 'SENT' || d.status === 'DISMISSED') {
            completedEmailDraftIds.add(d.id);
          }
        }
      }

      // Step 4: filter out completed cards — same predicate as listChannelMessages
      const unresolvedCards = madisonMsgs.filter(m => {
        if (m.quickAction === 'madison_sms_draft') {
          try {
            const meta = JSON.parse(m.metadata ?? '{}');
            return Boolean(meta.draftId) && !completedSmsDraftIds.has(meta.draftId);
          } catch { return false; }
        }
        if (m.quickAction === 'madison_email_draft') {
          try { const meta = JSON.parse(m.metadata ?? '{}'); return !completedEmailDraftIds.has(meta.draftId); } catch { return true; }
        }
        if (m.quickAction === 'madison_call_summary') {
          try { const meta = JSON.parse(m.metadata ?? '{}'); return !meta.actedBy; } catch { return true; }
        }
        return true;
      });

      // Step 5: sort persisted canonical cards by latest activity. This read
      // has no Madison, LLM, Shadow, retry, or reconciliation side effects.

      return unresolvedCards
        .sort((a, b) => {
          const tsA = Number(a.lastActivityAt ?? new Date(a.createdAt as Date).getTime());
          const tsB = Number(b.lastActivityAt ?? new Date(b.createdAt as Date).getTime());
          return tsB - tsA || b.id - a.id;
        })
        .map(m => ({
          id: m.id,
          ts: Number(m.lastActivityAt ?? new Date(m.createdAt as Date).getTime()),
          quickAction: m.quickAction,
          body: m.body,
          metadata: m.metadata ?? null,
          mediaUrl: m.mediaUrl ?? null,
        })).sort((a, b) => b.ts - a.ts || b.id - a.id);
    }),

  /**
   * awardFocusPoints — called by the client after a successful Send in Focus Mode.
   * Upserts 10 points for the calling agent for the current week.
   * Purely additive — does not affect any send/dismiss logic.
   */
  awardFocusPoints: opsChatProcedure
    .mutation(async ({ ctx }) => {
      const db = await getDb();
      if (!db) return { ok: false };
      const agentName = ctx.opsCaller.name;
      // Monday of the current week (YYYY-MM-DD)
      const now = new Date();
      const day = now.getDay(); // 0=Sun, 1=Mon...
      const diff = (day === 0 ? -6 : 1 - day);
      const monday = new Date(now);
      monday.setDate(now.getDate() + diff);
      const weekStart = monday.toISOString().slice(0, 10);
      const nowDate = new Date();
      await db
        .insert(focusPoints)
        .values({ agentName, points: 10, weekStart, createdAt: nowDate, updatedAt: nowDate })
        .onDuplicateKeyUpdate({ set: { points: sql`${focusPoints.points} + 10`, updatedAt: nowDate } });
      return { ok: true };
    }),

  /**
   * getFocusLeaderboard — top agents by points for the current week.
   */
  getFocusLeaderboard: opsChatProcedure
    .query(async () => {
      const db = await getDb();
      if (!db) return [];
      const now = new Date();
      const day = now.getDay();
      const diff = (day === 0 ? -6 : 1 - day);
      const monday = new Date(now);
      monday.setDate(now.getDate() + diff);
      const weekStart = monday.toISOString().slice(0, 10);
      const rows = await db
        .select({ agentName: focusPoints.agentName, points: focusPoints.points })
        .from(focusPoints)
        .where(eq(focusPoints.weekStart, weekStart))
        .orderBy(desc(focusPoints.points))
        .limit(10);
      return rows;
    }),

  /**
   * getMyFocusPoints — current caller's weekly point total.
   */
  getMyFocusPoints: opsChatProcedure
    .query(async ({ ctx }) => {
      const db = await getDb();
      if (!db) return { points: 0 };
      const agentName = ctx.opsCaller.name;
      const now = new Date();
      const day = now.getDay();
      const diff = (day === 0 ? -6 : 1 - day);
      const monday = new Date(now);
      monday.setDate(now.getDate() + diff);
      const weekStart = monday.toISOString().slice(0, 10);
      const [row] = await db
        .select({ points: focusPoints.points })
        .from(focusPoints)
        .where(and(eq(focusPoints.agentName, agentName), eq(focusPoints.weekStart, weekStart)))
        .limit(1);
      return { points: row?.points ?? 0 };
    }),

  /**
   * getFocusCardContext — returns booking context for the current Focus Mode card.
   * Strategy (in order):
   *   1. SMS/email draft: read resolvedContext.cleanerJobId → direct job lookup (team, date, address, cleaner)
   *   2. Call summary: parse cleanerPhone/cleanerName from metadata → cleanerProfiles → today's jobs
   *   3. Fallback: look up by senderName if phone lookup failed
   */
  getFocusCardContext: opsChatProcedure
    .input(z.object({
      quickAction: z.string(),
      metadata: z.string().nullable(),
    }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return null;
      const today = todayDateString();

      type JobRow = { jobDate: string; jobAddress: string | null; customerName: string | null; teamName: string | null; serviceType: string | null; bookingStatus: string | null; serviceDateTime: string | null };

      try {
        const meta = JSON.parse(input.metadata ?? '{}');

        // ── Strategy 1: SMS/email draft — use resolvedContext.cleanerJobId ──────
        if (input.quickAction === 'madison_sms_draft' || input.quickAction === 'madison_email_draft') {
          const draftId = meta.draftId;
          if (draftId) {
            const [draft] = input.quickAction === 'madison_sms_draft'
              ? await db
                  .select({ resolvedContext: madisonSmsDrafts.resolvedContext, senderName: madisonSmsDrafts.senderName })
                  .from(madisonSmsDrafts)
                  .where(eq(madisonSmsDrafts.id, draftId))
                  .limit(1)
              : await db
                  .select({ resolvedContext: madisonEmailDrafts.resolvedContext, senderName: madisonEmailDrafts.senderName })
                  .from(madisonEmailDrafts)
                  .where(eq(madisonEmailDrafts.id, draftId))
                  .limit(1);

            if (draft) {
              const rc = draft.resolvedContext as Record<string, unknown> | null;
              const jobId = rc?.cleanerJobId as number | undefined;
              const cleanerPhone = rc?.cleanerPhone as string | undefined;
              const cleanerNameFromCtx = rc?.senderName as string | undefined ?? draft.senderName ?? null;

              if (jobId) {
                // Direct job lookup — most accurate
                const [job] = await db
                  .select({
                    jobDate: cleanerJobs.jobDate,
                    jobAddress: cleanerJobs.jobAddress,
                    customerName: cleanerJobs.customerName,
                    teamName: cleanerJobs.teamName,
                    serviceType: cleanerJobs.serviceType,
                    bookingStatus: cleanerJobs.bookingStatus,
                    serviceDateTime: cleanerJobs.serviceDateTime,
                  })
                  .from(cleanerJobs)
                  .where(eq(cleanerJobs.id, jobId))
                  .limit(1);
                if (job) {
                  return {
                    cleanerName: cleanerNameFromCtx,
                    cleanerPhone: cleanerPhone ?? null,
                    todayJobs: [job as JobRow],
                  };
                }
              }

              // No jobId in resolvedContext — fall through to phone/name lookup below
              if (cleanerPhone || cleanerNameFromCtx) {
                let profileId: number | null = null;
                if (cleanerPhone) {
                  const phoneDigits = cleanerPhone.replace(/^\+1/, '').replace(/[^\d]/g, '');
                  const [profile] = await db
                    .select({ id: cleanerProfiles.id, name: cleanerProfiles.name })
                    .from(cleanerProfiles)
                    .where(sameCleanerPhone(cleanerProfiles.phone, phoneDigits))
                    .limit(1);
                  if (profile) { profileId = profile.id; }
                }
                if (!profileId && cleanerNameFromCtx) {
                  const [profile] = await db
                    .select({ id: cleanerProfiles.id })
                    .from(cleanerProfiles)
                    .where(eq(cleanerProfiles.name, cleanerNameFromCtx))
                    .limit(1);
                  if (profile) { profileId = profile.id; }
                }
                if (profileId) {
                  const jobs = await db
                    .select({
                      jobDate: cleanerJobs.jobDate,
                      jobAddress: cleanerJobs.jobAddress,
                      customerName: cleanerJobs.customerName,
                      teamName: cleanerJobs.teamName,
                      serviceType: cleanerJobs.serviceType,
                      bookingStatus: cleanerJobs.bookingStatus,
                      serviceDateTime: cleanerJobs.serviceDateTime,
                    })
                    .from(cleanerJobs)
                    .where(and(eq(cleanerJobs.cleanerProfileId, profileId), eq(cleanerJobs.jobDate, today)))
                    .orderBy(cleanerJobs.serviceDateTime);
                  return { cleanerName: cleanerNameFromCtx, cleanerPhone: cleanerPhone ?? null, todayJobs: jobs as JobRow[] };
                }
              }
            }
          }
          return { cleanerName: null, cleanerPhone: null, todayJobs: [] };
        }

        // ── Strategy 2: Call summary — parse cleanerPhone/cleanerName from metadata ──
        if (input.quickAction === 'madison_call_summary') {
          const cleanerPhone = meta.cleanerPhone ?? null;
          const cleanerName = meta.cleanerName ?? null;
          if (!cleanerPhone && !cleanerName) return { cleanerName: null, cleanerPhone: null, todayJobs: [] };

          let profileId: number | null = null;
          if (cleanerPhone) {
            const [profile] = await db
              .select({ id: cleanerProfiles.id, name: cleanerProfiles.name })
              .from(cleanerProfiles)
              .where(sameCleanerPhone(cleanerProfiles.phone, cleanerPhone))
              .limit(1);
            if (profile) { profileId = profile.id; }
          }
          if (!profileId && cleanerName) {
            const [profile] = await db
              .select({ id: cleanerProfiles.id, phone: cleanerProfiles.phone })
              .from(cleanerProfiles)
              .where(eq(cleanerProfiles.name, cleanerName))
              .limit(1);
            if (profile) { profileId = profile.id; }
          }
          const todayJobs: JobRow[] = [];
          if (profileId) {
            const jobs = await db
              .select({
                jobDate: cleanerJobs.jobDate,
                jobAddress: cleanerJobs.jobAddress,
                customerName: cleanerJobs.customerName,
                teamName: cleanerJobs.teamName,
                serviceType: cleanerJobs.serviceType,
                bookingStatus: cleanerJobs.bookingStatus,
                serviceDateTime: cleanerJobs.serviceDateTime,
              })
              .from(cleanerJobs)
              .where(and(eq(cleanerJobs.cleanerProfileId, profileId), eq(cleanerJobs.jobDate, today)))
              .orderBy(cleanerJobs.serviceDateTime);
            todayJobs.push(...(jobs as JobRow[]));
          }
          return { cleanerName, cleanerPhone, todayJobs };
        }
      } catch (err) {
        console.warn('[getFocusCardContext] error:', err);
      }
      return { cleanerName: null, cleanerPhone: null, todayJobs: [] };
    }),

  /**
   * searchCsCustomers — searches ALL historical conversation_sessions by name or phone.
   * Deduplicates by normalized phone (last 10 digits).
   * For each phone group returns the actual newest session row (updatedAt DESC, id DESC).
   * No Inbox2 admission filters — this is a historical CRM search.
   */
  searchCsCustomers: opsChatProcedure
    .input(z.object({ query: z.string().min(1).max(100) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database unavailable");
      const q = input.query.trim();
      if (!q) return [];

      // Detect phone-style query: mostly digits/separators
      const digits = q.replace(/[^\d]/g, "");
      const nonDigitNonSep = q.replace(/[\d\s\-().+]/g, "");
      const isPhoneSearch = digits.length >= 4 && nonDigitNonSep.length === 0;

      const whereClause = isPhoneSearch
        ? sql`RIGHT(REGEXP_REPLACE(${conversationSessions.leadPhone}, '[^0-9]', ''), 10) LIKE ${`%${digits.slice(-10)}%`}`
        : sql`(${conversationSessions.leadName} LIKE ${`%${q}%`} OR (${digits.length} >= 4 AND RIGHT(REGEXP_REPLACE(${conversationSessions.leadPhone}, '[^0-9]', ''), 10) LIKE ${`%${digits}%`}))`;

      const rows = await db
        .select({
          id: conversationSessions.id,
          leadName: conversationSessions.leadName,
          leadPhone: conversationSessions.leadPhone,
          leadSource: conversationSessions.leadSource,
          csQueue: conversationSessions.csQueue,
          updatedAt: conversationSessions.updatedAt,
          messageHistory: conversationSessions.messageHistory,
        })
        .from(conversationSessions)
        .where(whereClause)
        .orderBy(desc(conversationSessions.updatedAt), desc(conversationSessions.id))
        .limit(200);

      // Deduplicate by normalized phone — first row per phone is the newest (guaranteed by ORDER BY)
      const seen = new Map<string, typeof rows[0]>();
      for (const row of rows) {
        const normPhone = row.leadPhone
          ? row.leadPhone.replace(/[^\d]/g, "").slice(-10)
          : `__nophone_${row.id}`;
        if (!seen.has(normPhone)) {
          seen.set(normPhone, row);
        }
      }

      const deduped = Array.from(seen.values()).slice(0, 20);
      // Batch cleaner identity lookup — same logic as Stage 4b in listCsInbox
      const searchPhones = deduped.map(r => r.leadPhone ? r.leadPhone.replace(/[^\d]/g, '').slice(-10) : '').filter(Boolean);
      const searchCleanerSet = new Set<string>();
      if (searchPhones.length > 0) {
        try {
          const [cleanerRows] = await db.execute(
            sql`SELECT RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 10) as phone10
                FROM cleaner_profiles
                WHERE isActive = 1
                AND RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 10) IN (${sql.raw(searchPhones.map(p => `'${p}'`).join(','))})`
          );
          for (const row of (cleanerRows as any[])) {
            if (row.phone10) searchCleanerSet.add(String(row.phone10));
          }
        } catch (err) {
          console.warn('[searchCsCustomers] cleaner lookup failed:', err);
        }
      }

      return deduped.map((row) => {
        let lastMsgPreview = "";
        let lastMsgRole = "";
        try {
          const history = JSON.parse(row.messageHistory ?? "[]");
          if (Array.isArray(history) && history.length > 0) {
            const last = history[history.length - 1];
            lastMsgPreview = (typeof last?.content === "string" ? last.content : "").slice(0, 80);
            lastMsgRole = last?.role ?? "";
          }
        } catch {}
        return {
          sessionId: row.id,
          name: row.leadName ?? "",
          phone: row.leadPhone ?? "",
          lastInteractionAt: row.updatedAt ? new Date(row.updatedAt).getTime() : 0,
          lastMsgPreview,
          lastMsgRole,
          leadSource: row.leadSource ?? "",
          csQueue: row.csQueue ?? null,
          personType: (row.csQueue === "Teams" || searchCleanerSet.has(row.leadPhone ? row.leadPhone.replace(/[^\d]/g, '').slice(-10) : '')) ? "team" as const : "customer" as const,
        };
      });
    }),
});
/** Convert a display name to a URL-safe slug for dmThread keys (legacy fallback only) */
function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

/**
 * Build a stable DM thread key from two participant keys (emails or slugs).
 * Keys are sorted so A::B and B::A always produce the same thread.
 */
function buildDmThread(keyA: string, keyB: string): string {
  return [keyA, keyB].sort().join("::");
}
