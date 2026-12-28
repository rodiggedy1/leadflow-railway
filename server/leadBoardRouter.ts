/**
 * Command chat lead list (Leads Phase A, owner-approved 2026-12-13): which leads need a call or a reply now, how many times
 * each was called and with what result, and when the next call is due. Signed-in staff only.
 * Nothing here sends a text or places a call; "Save result" only records what staff tell us about a call.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { adminAgentProcedure, agentProcedure, router } from "./_core/trpc";
import { sharedRead } from "./commandChatInboxShared";
import { getDb } from "./db";
import {
  CALL_RESULTS, isOfficeOpen, leadBoardState, actNowRank,
  type CallResult, type LeadBoardState,
} from "./leads/leadFollowUpRules";
import {
  findUnlistedLeads, leadPhoneKey, listLastStaffTextTimes, listLeadCalls, readLeadSessions, saveLeadCallResult,
  type LeadSessionFacts, type StoredAttempt,
} from "./leads/leadCallStore";
import {
  listFollowUpTextsForPhones, listRecentFollowUpTexts, readFollowUpTextSettings, runLeadFollowUpTexts, saveFollowUpTextSettings,
  type FollowUpTextRow,
} from "./leads/leadFollowUpTextJob";
import { LOST_REASONS, LOST_REASON_LABEL, markLeadLost, undoLeadLost } from "./leads/leadLostStore";
import {
  finishLeadFollowUp, followUpFor, listAllOpenLeadFollowUps, listOpenLeadFollowUps, setLeadFollowUp,
  type StoredFollowUp,
} from "./leads/leadFollowUpStore";
import { runLeadReview } from "./leads/leadReview";
import { readThumbtackBought, type ThumbtackBought } from "./leads/thumbtackBought";
import { listRecentNudges, productionNudgeDeps, readNudgeSettings, runConversationFollowUps, saveNudgeSettings } from "./leads/conversationFollowUpJob";

const DAY = 86_400_000;
const LOST_STAGES = new Set(["LOST", "NOT_INTERESTED"]);

const boardInput = z.object({
  leads: z.array(z.object({
    key: z.string().min(1).max(64),
    sessionId: z.number().int().positive().nullable(),
    phone: z.string().max(40).nullable(),
    receivedAtMs: z.number().int().nonnegative(),
    isBooked: z.boolean(),
  })).max(800),
  includeUnlisted: z.boolean().default(true),
});

async function database() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The lead list is unavailable right now. Please try again." });
  return db;
}

export interface BoardCall {
  callKey: string; source: "quo" | "bridge" | "manual"; direction: "outgoing" | "incoming"; startedAtMs: number; durationSec: number | null;
  outcome: string; result: CallResult | null; callbackAtMs: number | null; agentName: string | null; resultNote: string | null; resultByName: string | null;
}

function boardCall(attempt: StoredAttempt): BoardCall {
  return {
    callKey: attempt.callKey, source: attempt.source, direction: attempt.direction, startedAtMs: attempt.startedAtMs, durationSec: attempt.durationSec,
    outcome: attempt.outcome, result: attempt.result, callbackAtMs: attempt.callbackAtMs, agentName: attempt.agentName,
    resultNote: attempt.resultNote, resultByName: attempt.resultByName,
  };
}

/** Pure: the board entry for one lead from its conversation facts, its calls and its open follow-up. Exported for tests. */
export function boardEntry(input: { receivedAtMs: number; isBooked: boolean; session: LeadSessionFacts | null; calls: StoredAttempt[]; followUp?: StoredFollowUp | null }, now: number): LeadBoardState & { calls: BoardCall[] } {
  const session = input.session;
  const state = leadBoardState({
    receivedAtMs: input.receivedAtMs,
    isBooked: input.isBooked || Boolean(session?.isBooked),
    isLost: session ? LOST_STAGES.has(session.stage ?? "") : false,
    optedOut: Boolean(session?.optedOut),
    customerSpokeLast: Boolean(session?.customerSpokeLast),
    lastCustomerMessageAtMs: session?.lastCustomerMessageAtMs ?? null,
    attempts: input.calls,
    followUp: input.followUp ? { dueAtMs: input.followUp.dueAtMs, setAtMs: input.followUp.setAtMs, reason: input.followUp.reason, byName: input.followUp.byName } : null,
  }, now);
  return { ...state, calls: input.calls.slice(-10).reverse().map(boardCall) };
}

/** Automatic follow-up texts for the lead card (Phase B1): what went out (or would have, in preview) and whether the offer did. */
export interface BoardText { step: FollowUpTextRow["step"]; status: FollowUpTextRow["status"]; atMs: number; reason: string | null }
function textsFor(rows: FollowUpTextRow[], phoneKey: string | null): { texts: BoardText[]; offerSent: boolean } {
  const mine = phoneKey ? rows.filter(row => row.leadPhone === phoneKey) : [];
  return {
    texts: mine.map(row => ({ step: row.step, status: row.status, atMs: row.sentAtMs ?? row.createdAtMs, reason: row.reason })),
    offerSent: mine.some(row => row.step === "offer" && (row.status === "sent" || row.status === "sending")),
  };
}

function callsFor(calls: StoredAttempt[], sessionId: number | null, phoneKey: string | null): StoredAttempt[] {
  return calls.filter(call => (sessionId !== null && call.sessionId === sessionId) || (phoneKey !== null && call.leadPhone === phoneKey));
}

function logFollowUpReadError(error: unknown): StoredFollowUp[] {
  console.error("[LeadFollowUp] follow-ups could not be read:", error instanceof Error ? error.message.slice(0, 200) : "unknown");
  return [];
}

/** Leads with an open follow-up that are not on the list yet (their conversations), with those follow-ups. */
export async function followUpOnlyLeads(db: Parameters<typeof listAllOpenLeadFollowUps>[0], input: { knownSessionIds: number[]; knownPhones: string[] }, now: number) {
  const knownSessions = new Set(input.knownSessionIds);
  const knownPhones = new Set(input.knownPhones.map(leadPhoneKey).filter((p): p is string => p !== null));
  const missing = (await listAllOpenLeadFollowUps(db, 200, now)).filter(item => !knownPhones.has(item.leadPhone) && !(item.sessionId !== null && knownSessions.has(item.sessionId)));
  if (!missing.length) return { sessions: [] as LeadSessionFacts[], followUps: [] as StoredFollowUp[] };
  const found = await readLeadSessions(db, {
    sessionIds: missing.map(item => item.sessionId).filter((id): id is number => id !== null),
    phones: missing.filter(item => item.sessionId === null).map(item => item.leadPhone),
  });
  const sessions = new Map<number, LeadSessionFacts>();
  for (const item of missing) {
    const session = (item.sessionId !== null ? found.byId.get(item.sessionId) : undefined) ?? found.byPhone.get(item.leadPhone);
    if (session && !knownSessions.has(session.id) && !knownPhones.has(leadPhoneKey(session.leadPhone) ?? "")) sessions.set(session.id, session);
  }
  return { sessions: Array.from(sessions.values()), followUps: missing };
}

export const leadBoardRouter = router({
  // "Leads right now" card (owner-approved 2026-12-24): today's leads by source and stage, with live call/text rings. Read only.
  pipelineToday: agentProcedure.query(async () => {
    const [{ readLeadPipelineToday }, { liveCallPhones }] = await Promise.all([import("./leads/leadPipelineToday"), import("./leads/liveCalls")]);
    const now = Date.now();
    return readLeadPipelineToday(await database(), now, liveCallPhones(now));
  }),
  // "Follow-ups right now" card (owner-approved 2026-12-24, step 1): who gets followed up next and when. Read only.
  followUps: agentProcedure.query(async () => {
    const { readFollowUpBoard } = await import("./leads/followUpBoard");
    return readFollowUpBoard(await database(), Date.now());
  }),
  // Waiting on reply (owner-approved 2026-12-25): customers we asked something by text who haven't answered. Read only;
  // every board's top bar asks for it, so one read serves everyone for a minute.
  waitingOnReply: agentProcedure.query(async () => {
    const { cachedWaitingOnReply } = await import("./leads/waitingOnReplyCache");
    return cachedWaitingOnReply(await database(), Date.now());
  }),
  dismissWaitingOnReply: agentProcedure.input(z.object({
    phone: z.string().min(1).max(40), askedAtMs: z.number().finite(),
  })).mutation(async ({ input }) => {
    const { dismissWaiting } = await import("./leads/waitingOnReply");
    const { forgetWaitingOnReply } = await import("./leads/waitingOnReplyCache");
    await dismissWaiting(await database(), input.phone, input.askedAtMs);
    forgetWaitingOnReply();
    return { ok: true as const };
  }),
  // Lead side panel (owner-approved 2026-12-24): one lead's calls and texts, newest first. Read only.
  history: agentProcedure.input(z.object({
    sessionId: z.number().int().positive().nullable(), phone: z.string().max(40).nullable(),
  })).query(async ({ input }) => {
    const { readLeadHistory } = await import("./leads/leadHistory");
    return readLeadHistory(await database(), input, Date.now());
  }),
  // Database cost (owner, 2026-12-28): one shared copy per lead list for every open board and tab (the board does not depend
  // on who asks; the access check above still runs for each request). Fresh for at most 15 seconds, rebuilt at once after
  // any new text, call, board signal or staff change (claims, results, follow-ups).
  board: agentProcedure.input(boardInput).query(({ input }) => sharedRead("board", `leadBoard.board:${JSON.stringify(input)}`, async () => {
    const db = await database();
    const now = Date.now();
    const leads = input.leads;
    const sessionIds = leads.map(lead => lead.sessionId).filter((id): id is number => id !== null);
    const phonesWithoutSession = leads.filter(lead => lead.sessionId === null).map(lead => lead.phone ?? "");
    const sessions = await readLeadSessions(db, { sessionIds, phones: phonesWithoutSession });
    const unlisted = input.includeUnlisted
      ? await findUnlistedLeads(db, { sinceMs: now - 7 * DAY, excludeSessionIds: [...sessionIds, ...Array.from(sessions.byPhone.values()).map(s => s.id)], excludePhones: leads.map(lead => lead.phone ?? "") })
      : [];
    const oldest = Math.min(now, ...leads.map(lead => lead.receivedAtMs), ...unlisted.map(lead => lead.createdAtMs ?? now));
    const sinceMs = Math.max(oldest - DAY, now - 30 * DAY);
    const allPhones = [...leads.map(lead => lead.phone ?? ""), ...unlisted.map(lead => lead.leadPhone ?? "")];
    const allSessionIds = [...sessionIds, ...unlisted.map(lead => lead.id)];
    // Lead follow-ups (owner-approved 2026-12-13). Best-effort: the lead list still works if they cannot be read.
    const followUps = await listOpenLeadFollowUps(db, { phones: allPhones, sessionIds: allSessionIds }, now).catch(logFollowUpReadError);
    // A lead with an open follow-up stays on the list even when its card is no longer loaded (or it is older than 7 days).
    const extra = input.includeUnlisted ? await followUpOnlyLeads(db, {
      knownSessionIds: [...allSessionIds, ...Array.from(sessions.byPhone.values()).map(s => s.id)], knownPhones: allPhones,
    }, now).catch(error => { logFollowUpReadError(error); return { sessions: [] as LeadSessionFacts[], followUps: [] as StoredFollowUp[] }; }) : { sessions: [] as LeadSessionFacts[], followUps: [] as StoredFollowUp[] };
    followUps.push(...extra.followUps);
    unlisted.push(...extra.sessions);
    allPhones.push(...extra.sessions.map(lead => lead.leadPhone ?? ""));
    allSessionIds.push(...extra.sessions.map(lead => lead.id));
    const callsSince = Math.min(sinceMs, ...extra.sessions.map(lead => (lead.createdAtMs ?? now) - DAY));
    const calls = await listLeadCalls(db, { phones: allPhones, sessionIds: allSessionIds, sinceMs: callsSince }, now);
    // Best-effort: the lead list still works if the follow-up text log cannot be read.
    const textRows = await listFollowUpTextsForPhones(db, allPhones, sinceMs).catch(() => [] as FollowUpTextRow[]);
    // Tab alerts (owner-approved 2026-12-15): when staff last texted each lead. Best-effort: without it, only a call stops a blink.
    const staffTexts = await listLastStaffTextTimes(db, allPhones).catch(error => {
      console.error("[LeadBoard] Could not read staff text times:", error instanceof Error ? error.message : String(error));
      return new Map<string, number>();
    });
    const staffTextFor = (phoneKey: string | null) => ({ lastStaffTextAtMs: phoneKey ? staffTexts.get(phoneKey) ?? null : null });
    // Bought / Not bought marks on Thumbtack cards (owner-approved 2026-12-24, same rule as the "Leads right now" card).
    // Best-effort: without it the cards show no mark.
    const leadSessions = leads.map(lead => lead.sessionId !== null ? sessions.byId.get(lead.sessionId) ?? null : sessions.byPhone.get(leadPhoneKey(lead.phone) ?? "") ?? null);
    const bought = await readThumbtackBought(db, [...leadSessions.filter((s): s is LeadSessionFacts => s !== null), ...unlisted], now).catch(error => {
      console.error("[LeadBoard] Could not read Thumbtack bought status:", error instanceof Error ? error.message.slice(0, 200) : "unknown");
      return new Map<number, ThumbtackBought>();
    });
    const thumbtackFor = (session: LeadSessionFacts | null) => ({ thumbtack: session ? bought.get(session.id) ?? null : null });

    const states = leads.map(lead => {
      const phoneKey = leadPhoneKey(lead.phone);
      const session = lead.sessionId !== null ? sessions.byId.get(lead.sessionId) ?? null : phoneKey ? sessions.byPhone.get(phoneKey) ?? null : null;
      const sessionId = session?.id ?? lead.sessionId;
      return { key: lead.key, sessionId: lead.sessionId ?? session?.id ?? null, ...boardEntry({ receivedAtMs: lead.receivedAtMs, isBooked: lead.isBooked, session, calls: callsFor(calls, sessionId, phoneKey), followUp: followUpFor(followUps, sessionId, phoneKey) }, now), ...textsFor(textRows, phoneKey), ...staffTextFor(phoneKey), ...thumbtackFor(session) };
    });
    const unlistedEntries = unlisted.map(session => {
      const receivedAtMs = session.createdAtMs ?? now;
      return {
        sessionId: session.id, name: session.leadName ?? "New lead", phone: session.leadPhone, source: session.leadSource, receivedAtMs,
        serviceType: session.serviceType, bedrooms: session.bedrooms, bathrooms: session.bathrooms, price: session.quotedPrice, address: session.address, city: session.city ?? null, claimedBy: session.claimedBy ?? null,
        ...boardEntry({ receivedAtMs, isBooked: false, session, calls: callsFor(calls, session.id, leadPhoneKey(session.leadPhone)), followUp: followUpFor(followUps, session.id, leadPhoneKey(session.leadPhone)) }, now),
        ...textsFor(textRows, leadPhoneKey(session.leadPhone)),
        ...staffTextFor(leadPhoneKey(session.leadPhone)),
        ...thumbtackFor(session),
      };
    }).filter(entry => entry.group !== "done"); // closed leads that were never on the list stay off it
    return { serverNow: now, officeOpen: isOfficeOpen(now), states, unlisted: unlistedEntries.sort((a, b) => actNowRank(a) - actNowRank(b) || b.receivedAtMs - a.receivedAtMs) };
  })),

  saveResult: agentProcedure.input(z.object({
    phone: z.string().min(7).max(40),
    sessionId: z.number().int().positive().nullable(),
    callKey: z.string().min(1).max(96).nullable(),
    result: z.enum(CALL_RESULTS as unknown as [CallResult, ...CallResult[]]),
    note: z.string().max(500).nullable().optional(),
    callbackAtMs: z.number().int().positive().nullable().optional(),
  })).mutation(async ({ input, ctx }) => {
    const db = await database();
    try {
      const saved = await saveLeadCallResult(db, {
        phone: input.phone, sessionId: input.sessionId, callKey: input.callKey, result: input.result, note: input.note ?? null,
        callbackAtMs: input.callbackAtMs ?? null, byName: ctx.agent.agentName, byAgentId: ctx.agent.agentId,
      });
      console.log(`[LeadCalls] ${ctx.agent.agentName} saved "${input.result}" for lead …${input.phone.replace(/\D/g, "").slice(-4)}`);
      return { success: true, callKey: saved.callKey };
    } catch (error) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "The result could not be saved." });
    }
  }),

  /**
   * Lead follow-ups (owner-approved 2026-12-13): "Follow up…" on a lead card sets (or moves) the lead's follow-up; "Done"
   * closes it. Nothing is sent to the customer.
   */
  setFollowUp: agentProcedure.input(z.object({
    phone: z.string().min(7).max(40),
    sessionId: z.number().int().positive().nullable(),
    dueAtMs: z.number().int().positive(),
    reason: z.string().max(120).nullable().optional(),
  })).mutation(async ({ input, ctx }) => {
    const db = await database();
    try {
      const saved = await setLeadFollowUp(db, { phone: input.phone, sessionId: input.sessionId, dueAtMs: input.dueAtMs, reason: input.reason ?? null, byName: ctx.agent.agentName, byAgentId: ctx.agent.agentId });
      console.log(`[LeadFollowUp] ${ctx.agent.agentName} set a follow-up for lead …${saved.leadPhone.slice(-4)}`);
      return { success: true, dueAtMs: saved.dueAtMs };
    } catch (error) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "The follow-up could not be saved." });
    }
  }),
  finishFollowUp: agentProcedure.input(z.object({
    phone: z.string().min(7).max(40),
  })).mutation(async ({ input, ctx }) => {
    const db = await database();
    try {
      const finished = await finishLeadFollowUp(db, { phone: input.phone, byName: ctx.agent.agentName });
      console.log(`[LeadFollowUp] ${ctx.agent.agentName} marked the follow-up done for lead …${input.phone.replace(/\D/g, "").slice(-4)}${finished ? "" : " (none was open)"}`);
      return { success: true, finished };
    } catch (error) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "The follow-up could not be closed." });
    }
  }),

  /**
   * "Lost" button on a lead card (owner-approved 2026-12-13): same change as leads.markAsLost, and returns what the lead
   * looked like before so the card can offer Undo. Sends nothing.
   */
  markLost: agentProcedure.input(z.object({
    sessionId: z.number().int().positive(),
    reason: z.enum(LOST_REASONS),
  })).mutation(async ({ input, ctx }) => {
    const db = await database();
    try {
      const marked = await markLeadLost(db, input);
      console.log(`[LeadLost] ${ctx.agent.agentName} marked lead conversation ${input.sessionId} as lost (${LOST_REASON_LABEL[input.reason]})`);
      return { success: true, previous: marked.previous, alreadyLost: marked.alreadyLost };
    } catch (error) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "The lead could not be marked lost." });
    }
  }),
  /** Undo for "Lost": puts the lead back the way it was, only while it is still lost. Sends nothing. */
  undoLost: agentProcedure.input(z.object({
    sessionId: z.number().int().positive(),
    previous: z.object({
      stage: z.string().min(1).max(40),
      aiMode: z.union([z.literal(0), z.literal(1)]),
      isBooked: z.union([z.literal(0), z.literal(1)]),
      lostReason: z.string().max(50).nullable(),
    }),
  })).mutation(async ({ input, ctx }) => {
    const db = await database();
    try {
      const undone = await undoLeadLost(db, input);
      console.log(`[LeadLost] ${ctx.agent.agentName} undid lost for lead conversation ${input.sessionId} (${undone.restored ? "restored" : "no longer lost, left as is"})`);
      return { success: true, restored: undone.restored };
    } catch (error) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "The lead could not be restored." });
    }
  }),

  /** Automatic lead follow-up texts (Phase B1, owner-approved 2026-12-13): the switch, test numbers and the latest texts. Admin only. */
  followUpTexts: adminAgentProcedure.query(async () => {
    const db = await database();
    return { settings: await readFollowUpTextSettings(db), recent: await listRecentFollowUpTexts(db, 60) };
  }),
  setFollowUpTexts: adminAgentProcedure.input(z.object({
    mode: z.enum(["off", "preview", "on"]),
    testPhones: z.string().max(400).default(""),
  })).mutation(async ({ input, ctx }) => {
    const db = await database();
    const settings = await saveFollowUpTextSettings(db, input);
    console.log(`[LeadTexts] ${ctx.agent.agentName} set automatic lead texts to "${settings.mode}" (${settings.testPhones.length} test numbers)`);
    return settings;
  }),
  /** Same work as the 5-minute run (useful where scheduled jobs are off, like staging). Refused while switched off. */
  runFollowUpTextsNow: adminAgentProcedure.mutation(async ({ ctx }) => {
    const db = await database();
    const settings = await readFollowUpTextSettings(db);
    if (settings.mode === "off") throw new TRPCError({ code: "BAD_REQUEST", message: "Automatic lead texts are off. Choose Preview or On first." });
    const { sendSms } = await import("./openphone");
    const { appendCsOutboundMessage } = await import("./sms/appendCsOutboundMessage");
    const summary = await runLeadFollowUpTexts(db, {
      sendSms: ({ to, content }) => sendSms({ to, content }),
      appendToConversation: ({ phone, name, message, sentAtMs, messageId }) => appendCsOutboundMessage({
        db: db as any, recipientPhone: phone, recipientName: name ?? undefined, message, senderName: "Madison (automatic follow-up)", sentAt: sentAtMs, openPhoneMessageId: messageId,
      }),
    });
    console.log(`[LeadTexts] Run now by ${ctx.agent.agentName} (${summary.mode}): sent ${summary.sent}, preview ${summary.previewed}, held ${summary.held}, skipped ${summary.skipped}, failed ${summary.failed}`);
    return summary;
  }),
  /** Follow-ups in conversations (owner-approved 2026-12-13): the switch, test numbers and the latest follow-ups. Admin only. */
  conversationFollowUps: adminAgentProcedure.query(async () => {
    const db = await database();
    return { settings: await readNudgeSettings(db), recent: await listRecentNudges(db, 60) };
  }),
  setConversationFollowUps: adminAgentProcedure.input(z.object({
    mode: z.enum(["off", "preview", "on"]),
    testPhones: z.string().max(400).default(""),
    /** Existing customers who asked to book (owner-approved 2026-12-27). Left out = unchanged. */
    customerMode: z.enum(["off", "preview", "on"]).optional(),
  })).mutation(async ({ input, ctx }) => {
    const db = await database();
    const settings = await saveNudgeSettings(db, input);
    console.log(`[ConversationFollowUps] ${ctx.agent.agentName} set follow-ups in conversations to "${settings.mode}", existing customers "${settings.customerMode}" (${settings.testPhones.length} test numbers)`);
    return settings;
  }),
  /** Same work as the 5-minute run (useful where scheduled jobs are off, like staging). Refused while switched off. */
  runConversationFollowUpsNow: adminAgentProcedure.mutation(async ({ ctx }) => {
    const db = await database();
    const settings = await readNudgeSettings(db);
    if (settings.mode === "off" && settings.customerMode === "off") throw new TRPCError({ code: "BAD_REQUEST", message: "Follow-ups in conversations are off. Choose Preview or On first." });
    const summary = await runConversationFollowUps(db, await productionNudgeDeps(db));
    console.log(`[ConversationFollowUps] Run now by ${ctx.agent.agentName} (${summary.mode}): written ${summary.written}, sent ${summary.sent}, preview ${summary.previewed}, held ${summary.held}, to staff ${summary.toStaff}, stopped ${summary.stopped}, waiting ${summary.waiting}, skipped ${summary.skipped}, failed ${summary.failed}, customer cards ${summary.cards}`);
    return summary;
  }),
  /** Lead review (owner, 2026-12-13): where the newest leads stopped, with their conversations. Admins only; reads only. */
  review: adminAgentProcedure.input(z.object({ limit: z.number().int().min(10).max(100).default(30) }).optional())
    .mutation(async ({ input }) => runLeadReview(await database(), input?.limit ?? 30)),
});
