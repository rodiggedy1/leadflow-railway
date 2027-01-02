// Baseboard Leads (owner, 2026-12-17): the same leads and the same lead actions as the Leads column on the right of
// Command Chat, for the new Baseboard Leads page. Owner rule: keep every function of that column.
//
// Everything here is copied from CommandChatExactLive.tsx (the lead list, Claim / Unclaim, Book / Unbook, the office
// call, opening the text conversation and the "needs you" notices), using the same server calls with the same inputs.
// server/baseboardLeadsParity.test.ts fails if a call or an input drifts from Command Chat.
// Nothing here sends a text or places a call by itself: only the buttons the staff member presses do, as in Command Chat.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { useOpsStream } from "@/hooks/useOpsStream";
import {
  combineThumbtackCards, isHiddenBarkLead, leadClaimRoute, unlistedLeadId,
  type LeadBoardEntry, type UnlistedLeadEntry,
} from "@/components/LeadFollowUp";
import {
  leadForConversation, leadFromCommandMessage, nativeLeadToCommandLead, normalizedLeadPhone, smsInboxTimestamp,
  unlistedLeadToCommandLead,
  type ChannelMessage, type CommandLead, type NativeThumbtackLead, type SmsInboxConversation,
} from "@/pages/CommandChatExactLive";
import { liveRefresh } from "./liveRefresh";
import { refreshChannelFeed, useLiveBoardUpdates } from "@/lib/liveBoardUpdates";
import { THUMBTACK_FIRST_RESPONSE_PROMPT, buildThumbtackLeadDraftContext } from "@shared/claudeInitialLead";

export type { CommandLead, SmsInboxConversation };

const CHANNEL = "command" as const;

export function useBaseboardLeads() {
  const utils = trpc.useUtils();
  const { data: agentMe } = trpc.agents.me.useQuery(undefined, { staleTime: 5 * 60 * 1000, retry: 2, refetchOnWindowFocus: true });
  const isAuthenticated = Boolean(agentMe);
  const callerName = (agentMe as { name?: string } | null | undefined)?.name || "MIB Team";

  // ── Same queries as Command Chat ─────────────────────────────────────────────────────────────────────────
  // Load speed (owner, 2026-12-17), same loading order as Command Chat: the lead lists are each sent on their own, so
  // they never wait for the slower text inbox; the extras (booked status, calls and follow-ups, profile, photos) are
  // batched separately and start once the lead feed has loaded. Polling and live updates are unchanged.
  const ownRequest = { trpc: { context: { batch: "none" } } } as const;
  const background = { trpc: { context: { batch: "background" } } } as const;
  // Live board updates (owner-approved 2027-01-02, @/lib/liveBoardUpdates): a live signal downloads only what changed.
  const liveBoard = useLiveBoardUpdates(isAuthenticated);
  const channelQuery = trpc.opsChat.listChannelMessages.useQuery(
    { channel: CHANNEL },
    // New lead pops up right away (owner-approved 2026-12-21): the lead list keeps checking every 30 seconds even while
    // the tab is in the background, as a safety net behind the live "new lead" signal.
    // With live board updates on, the same 30-second check runs below as a changes-only check instead of a whole reload.
    { enabled: isAuthenticated, refetchInterval: liveBoard ? false : 30_000, refetchIntervalInBackground: true, ...ownRequest },
  );
  useEffect(() => {
    if (!isAuthenticated || !liveBoard) return;
    const timer = setInterval(() => { void refreshChannelFeed(utils, CHANNEL, true); }, 30_000);
    return () => clearInterval(timer);
  }, [isAuthenticated, liveBoard, utils]);
  const { data: channelMessages = [], isLoading: messagesLoading } = channelQuery;
  const backgroundReady = isAuthenticated && !messagesLoading;
  const { data: profile } = trpc.opsChat.getMyProfile.useQuery(undefined, { enabled: backgroundReady, retry: false, staleTime: 5 * 60 * 1000, ...background });
  const { data: photosData } = trpc.opsChat.getAllAgentPhotoMap.useQuery(undefined, { enabled: backgroundReady, retry: false, staleTime: 5 * 60 * 1000, ...background });
  const nativeThumbtackQuery = trpc.thumbtackLead.listNative.useQuery(undefined, {
    ...ownRequest,
    enabled: isAuthenticated,
    refetchInterval: 30_000,
    refetchIntervalInBackground: true, // keeps checking in a background tab too (owner-approved 2026-12-21)
  });
  const { data: nativeThumbtackLeads = [], isLoading: nativeThumbtackLoading } = nativeThumbtackQuery;
  const { data: smsInboxRows = [] } = trpc.commandCenter.listCommandChatInbox.useQuery(
    undefined,
    { enabled: isAuthenticated, staleTime: 30_000, refetchOnWindowFocus: false, refetchInterval: 15_000, ...ownRequest },
  );
  const smsInbox = useMemo(() => (smsInboxRows as unknown as SmsInboxConversation[])
    .filter((conversation) => Boolean(conversation.leadPhone))
    .sort((left, right) => smsInboxTimestamp(right) - smsInboxTimestamp(left)), [smsInboxRows]);

  const [optimisticClaimedBy, setOptimisticClaimedBy] = useState<Record<number, string | null>>({});
  const [optimisticBookedBySession, setOptimisticBookedBySession] = useState<Record<number, string>>({});
  const [optimisticUnbookedSessions, setOptimisticUnbookedSessions] = useState<Record<number, boolean>>({});
  const [leadBookingDraft, setLeadBookingDraft] = useState<{ lead: CommandLead; amount: string; error: string } | null>(null);
  const [notice, setNotice] = useState("");
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(""), 3000);
  }, []);
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);

  // ── The lead list (same as Command Chat) ─────────────────────────────────────────────────────────────────
  const rootMessages = useMemo(() => (channelMessages as ChannelMessage[]).filter((message) => !message.threadParentId), [channelMessages]);
  const rawCommandLeads = useMemo(() => {
    const parsedLeads = rootMessages.map(leadFromCommandMessage).filter((lead): lead is CommandLead => lead !== null);
    const nativeLeads = nativeThumbtackLeads as NativeThumbtackLead[];
    const nativeCards = nativeThumbtackLoading ? [] : nativeLeads.map(nativeLeadToCommandLead);
    const nonThumbtackLegacyLeads = parsedLeads.filter((lead) => lead.queue !== "incoming" || lead.sourceLabel.trim().toLowerCase() !== "thumbtack");
    return [...nonThumbtackLegacyLeads, ...nativeCards];
  }, [nativeThumbtackLeads, nativeThumbtackLoading, rootMessages]);
  const commandLeadSessionIds = useMemo(
    () => rawCommandLeads.map((lead) => lead.sessionId).filter((id): id is number => id !== null),
    [rawCommandLeads],
  );
  const { data: leadSessionStatuses = [] } = trpc.opsChat.getLeadSessionStatuses.useQuery(
    { sessionIds: commandLeadSessionIds },
    { enabled: backgroundReady && commandLeadSessionIds.length > 0, refetchInterval: 30_000, refetchIntervalInBackground: false, ...background },
  );
  const commandLeads = useMemo(() => {
    const statusById = new Map((leadSessionStatuses as Array<{ id: number; isBooked: boolean; bookedByAgentName: string | null }>).map((status) => [status.id, status]));
    return rawCommandLeads.map((lead) => {
      const status = lead.sessionId ? statusById.get(lead.sessionId) : undefined;
      const hasOptimisticClaim = Object.prototype.hasOwnProperty.call(optimisticClaimedBy, lead.id);
      const claimedBy = optimisticClaimedBy[lead.id] ?? null;
      const optimisticBookedBy = lead.sessionId ? optimisticBookedBySession[lead.sessionId] : undefined;
      const hydrated = status ? { ...lead, isBooked: status.isBooked, bookedByAgentName: status.bookedByAgentName } : lead;
      const unbooked = lead.sessionId ? optimisticUnbookedSessions[lead.sessionId] : false;
      const booked = unbooked ? { ...hydrated, isBooked: false, bookedByAgentName: null } : optimisticBookedBy ? { ...hydrated, isBooked: true, bookedByAgentName: optimisticBookedBy } : hydrated;
      return hasOptimisticClaim ? { ...booked, claimedBy } : booked;
    });
  }, [leadSessionStatuses, optimisticBookedBySession, optimisticClaimedBy, optimisticUnbookedSessions, rawCommandLeads]);
  const allLeads = commandLeads;
  // Leads Phase A (owner-approved 2026-12-13): who to call or answer now, calls so far and the next call, for every lead.
  const leadBoardInput = useMemo(() => ({
    leads: allLeads.slice(0, 800).map((lead) => {
      const received = lead.receivedAt ?? lead.ts;
      return { key: String(lead.id), sessionId: lead.sessionId, phone: lead.phone, receivedAtMs: Number.isFinite(received) ? Math.max(0, Math.round(received)) : Date.now(), isBooked: lead.isBooked };
    }),
    includeUnlisted: true,
  }), [allLeads]);
  const leadBoardQuery = trpc.leadBoard.board.useQuery(leadBoardInput, { enabled: backgroundReady, refetchInterval: 30_000, refetchIntervalInBackground: false, staleTime: 10_000, retry: false, ...background });
  const leadBoardData = leadBoardQuery.data as { states: Array<LeadBoardEntry & { key: string }>; unlisted: UnlistedLeadEntry[] } | undefined;
  const unlistedLeadCards = useMemo(() => (leadBoardData?.unlisted ?? []).map((entry) => unlistedLeadToCommandLead(entry as UnlistedLeadEntry)), [leadBoardData]);
  // TEMPORARY (owner request 2026-12-13): Bark leads without a real phone number are hidden and not counted (see isHiddenBarkLead).
  // Found Thumbtack cards take the Thumbtack feed's lead price, city and details; an unlinked feed card for the same lead is not shown twice.
  // Claim fix (owner-approved 2026-12-15): a combined card keeps the Thumbtack card's claim (and claims through Thumbtack),
  // and a found lead shows the claim saved on its conversation. Pressing Claim shows the name straight away.
  const leadQueueLeads = useMemo(() => combineThumbtackCards(allLeads, unlistedLeadCards, (found, feed) => ({
    ...feed, id: found.id, unlisted: true, sessionId: found.sessionId, name: found.name, phone: found.phone ?? feed.phone,
    receivedAt: found.receivedAt, ts: found.ts, queue: found.queue, claimedBy: feed.claimedBy ?? found.claimedBy, isBooked: found.isBooked || feed.isBooked,
    location: feed.location ?? found.location, address: feed.address ?? found.address, messageId: null, claimMessageId: feed.id > 0 ? feed.id : null,
  })).filter((lead) => !isHiddenBarkLead(lead)).map((lead) => lead.unlisted && Object.prototype.hasOwnProperty.call(optimisticClaimedBy, lead.id)
    ? { ...lead, claimedBy: optimisticClaimedBy[lead.id] ?? null } : lead), [allLeads, optimisticClaimedBy, unlistedLeadCards]);
  const leadBoard = useMemo(() => {
    if (!leadBoardData) return null;
    const map = new Map<string, LeadBoardEntry>();
    for (const state of leadBoardData.states) map.set(state.key, state as LeadBoardEntry);
    for (const entry of leadBoardData.unlisted) map.set(String(unlistedLeadId(entry.sessionId)), entry as LeadBoardEntry);
    return map;
  }, [leadBoardData]);
  const leadsLoading = isAuthenticated && (messagesLoading || nativeThumbtackLoading);
  // A failed load says so (with Try again) instead of looking like an empty list or loading forever.
  const leadsError = isAuthenticated && !leadsLoading && ((channelQuery.isError && !channelQuery.data) || (nativeThumbtackQuery.isError && !nativeThumbtackQuery.data));
  const retryLeads = () => { void channelQuery.refetch(); void nativeThumbtackQuery.refetch(); };

  // Leads Phase A: a short notice when a lead texts back or calls in and nobody has answered (once per moment, not on page load).
  const seenLeadMoments = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!leadBoard) return;
    const moments = leadQueueLeads.flatMap((lead) => {
      const entry = leadBoard.get(String(lead.id));
      if (entry?.group !== "act_now" || entry.waitingSinceMs === null) return [];
      const key = `${lead.id}:${entry.actNowReason}:${entry.waitingSinceMs}`;
      switch (entry.actNowReason) {
        case "replied": return [{ key, text: `${lead.name} replied — needs you (Leads, Needs you).` }];
        case "missed_call": return [{ key, text: `${lead.name} called and nobody picked up — call back (Leads, Needs you).` }];
        // Lead follow-ups (owner-approved 2026-12-13): a follow-up or callback that just came due.
        case "follow_up_due": return [{ key, text: `${lead.name} — follow-up due${entry.followUp?.reason ? `: ${entry.followUp.reason}` : ""} (Leads, Needs you).` }];
        case "callback_due": return [{ key, text: `${lead.name} — callback due (Leads, Needs you).` }];
        default: return [];
      }
    });
    if (seenLeadMoments.current === null) { seenLeadMoments.current = new Set(moments.map((moment) => moment.key)); return; }
    const fresh = moments.filter((moment) => !seenLeadMoments.current!.has(moment.key));
    for (const moment of fresh) seenLeadMoments.current.add(moment.key);
    if (fresh.length) showNotice(fresh.length === 1 ? fresh[0].text : `${fresh.length} leads need you now (Leads, Needs you).`);
  }, [leadBoard, leadQueueLeads, showNotice]);

  // ── Live updates (same events Command Chat listens to for the lead column) ───────────────────────────────
  const [selectedSmsConversation, setSelectedSmsConversation] = useState<SmsInboxConversation | null>(null);
  useOpsStream({
    // Spread over 0–3 seconds and gathered into one refresh, shared with Command Chat (owner-approved 2026-12-23, ./liveRefresh).
    onNewMessage: (updatedChannel) => {
      if (!updatedChannel || updatedChannel === CHANNEL) {
        liveRefresh.request(`feed:${CHANNEL}`, () => refreshChannelFeed(utils, CHANNEL, liveBoard));
        // New Thumbtack leads live in their own list; refresh it on the same signal (owner-approved 2026-12-21).
        liveRefresh.request("thumbtack-leads", () => utils.thumbtackLead.listNative.invalidate());
      }
    },
    onLeadUpdate: () => {
      liveRefresh.request("sms-inbox", () => utils.commandCenter.listCommandChatInbox.invalidate());
      const openConversationId = selectedSmsConversation?.id;
      if (openConversationId) liveRefresh.request(`sms-conversation:${openConversationId}`, () => utils.leads.getCsConversation.invalidate({ sessionId: openConversationId }));
    },
  }, { enabled: isAuthenticated, label: "BaseboardLeads" });

  // ── Actions (same as Command Chat) ───────────────────────────────────────────────────────────────────────
  const announceBooking = trpc.opsChat.announceBooking.useMutation({ onSuccess: (result: { manualHeaderBooking?: boolean } | undefined) => { void utils.opsChat.listChannelMessages.invalidate({ channel: "command" }); if (result?.manualHeaderBooking) { void utils.bookings.todayStats.invalidate(); void utils.commandCenter.getAgentPerformance.invalidate(); } } });
  const markLeadBookedMutation = trpc.opsChat.markLeadBooked.useMutation();
  const testBridgeMutation = trpc.commandCenter.startTwilioLeadBridge.useMutation();
  const claimCommandLead = trpc.opsChat.claimLead.useMutation({
    onSuccess: (result: { success: boolean; alreadyClaimedBy?: string | null; claimedBy?: string | null }, variables: { messageId: number }) => {
      if (!result.success) {
        setOptimisticClaimedBy((current) => ({ ...current, [variables.messageId]: result.alreadyClaimedBy ?? null }));
        showNotice(`Already claimed by ${result.alreadyClaimedBy ?? "another agent"}`);
        void Promise.all([
          utils.opsChat.listChannelMessages.invalidate({ channel: CHANNEL }),
          utils.thumbtackLead.listNative.invalidate(),
          utils.leadBoard.board.invalidate(),
        ]).finally(() => setOptimisticClaimedBy((current) => {
          const { [variables.messageId]: _removed, ...next } = current;
          return next;
        }));
        return;
      }
      setOptimisticClaimedBy((current) => ({ ...current, [variables.messageId]: result.claimedBy ?? null }));
      showNotice(`Lead claimed by ${result.claimedBy ?? "you"}`);
      void Promise.all([
        utils.opsChat.listChannelMessages.invalidate({ channel: CHANNEL }),
        utils.thumbtackLead.listNative.invalidate(),
        utils.leadBoard.board.invalidate(),
      ]).finally(() => setOptimisticClaimedBy((current) => {
        const { [variables.messageId]: _removed, ...next } = current;
        return next;
      }));
    },
    onError: (error: { message: string }, variables: { messageId: number }) => {
      setOptimisticClaimedBy((current) => {
        const next = { ...current };
        delete next[variables.messageId];
        return next;
      });
      showNotice(`Lead claim failed: ${error.message}`);
    },
  });
  const unclaimCommandLead = trpc.opsChat.unclaimLead.useMutation();
  const claimLead = useCallback((lead: CommandLead) => {
    if (lead.claimedBy || claimCommandLead.isPending || unclaimCommandLead.isPending) return;
    setOptimisticClaimedBy((current) => ({ ...current, [lead.id]: callerName }));
    const foundSessionId = leadClaimRoute(lead).claimFoundSessionId;
    claimCommandLead.mutate({ messageId: lead.id, ...(lead.sessionId ? { sessionId: lead.sessionId } : {}),
      ...(lead.negotiationId ? { nativeNegotiationId: lead.negotiationId } : {}),
      ...(foundSessionId ? { foundSessionId } : {}) });
  }, [callerName, claimCommandLead, unclaimCommandLead.isPending]);
  const unclaimLead = useCallback(async (lead: CommandLead) => {
    if (!lead.claimedBy || unclaimCommandLead.isPending) return;
    setOptimisticClaimedBy((current) => ({ ...current, [lead.id]: null }));
    try {
      const route = leadClaimRoute(lead);
      await unclaimCommandLead.mutateAsync({ messageId: route.unclaimMessageId ?? lead.id, ...(lead.sessionId ? { sessionId: lead.sessionId } : {}),
        ...(route.unclaimFoundSessionId ? { foundSessionId: route.unclaimFoundSessionId } : {}) });
      await Promise.all([
        utils.opsChat.listChannelMessages.invalidate({ channel: CHANNEL }),
        utils.thumbtackLead.listNative.invalidate(),
        utils.leadBoard.board.invalidate(),
      ]);
      showNotice(`${lead.name} is unclaimed.`);
    } catch (error) {
      setOptimisticClaimedBy((current) => {
        const { [lead.id]: _removed, ...next } = current;
        return next;
      });
      showNotice(error instanceof Error ? `Unclaim failed: ${error.message}` : "Unclaim failed.");
    } finally {
      setOptimisticClaimedBy((current) => {
        const { [lead.id]: _removed, ...next } = current;
        return next;
      });
    }
  }, [showNotice, unclaimCommandLead, utils]);
  const markLeadBookedFromQueue = useCallback(async (lead: CommandLead, bookedAmount: number) => {
    if (lead.isBooked || !lead.sessionId || markLeadBookedMutation.isPending) return;
    let marked = false;
    try {
      await markLeadBookedMutation.mutateAsync({ sessionId: lead.sessionId, bookedAmount });
      marked = true;
      setOptimisticBookedBySession((current) => ({ ...current, [lead.sessionId!]: callerName }));
      void utils.bookings.todayStats.invalidate();
      void utils.opsChat.getLeadSessionStatuses.invalidate({ sessionIds: commandLeadSessionIds });
      void utils.thumbtackLead.listNative.invalidate();
      await announceBooking.mutateAsync({
        channel: "command",
        personName: lead.name,
        amount: `$${bookedAmount.toLocaleString()}`,
        authorName: (profile as { name?: string } | undefined)?.name || callerName,
      });
      showNotice(`${lead.name} marked as booked and announced.`);
    } catch (error) {
      if (!marked && lead.sessionId) {
        setOptimisticBookedBySession((current) => {
          const next = { ...current };
          delete next[lead.sessionId!];
          return next;
        });
      }
      showNotice(marked ? "Lead marked booked, but the Command Chat announcement failed." : error instanceof Error ? `Booking update failed: ${error.message}` : "Booking update failed.");
    }
  }, [announceBooking, callerName, commandLeadSessionIds, markLeadBookedMutation, profile, showNotice, utils]);
  const requestLeadBooked = useCallback((lead: CommandLead) => {
    if (lead.isBooked || !lead.sessionId || markLeadBookedMutation.isPending) return;
    setLeadBookingDraft({ lead, amount: "", error: "" });
  }, [markLeadBookedMutation.isPending]);
  const unbookLeadMutation = trpc.opsChat.unbookLead.useMutation();
  const unbookLead = useCallback(async (lead: CommandLead) => {
    if (!lead.isBooked || !lead.sessionId || unbookLeadMutation.isPending) return;
    setOptimisticUnbookedSessions((current) => ({ ...current, [lead.sessionId!]: true }));
    try {
      await unbookLeadMutation.mutateAsync({ sessionId: lead.sessionId });
      await Promise.all([
        utils.bookings.todayStats.invalidate(),
        utils.opsChat.getTodayRevenue.invalidate(),
        utils.opsChat.getLeadSessionStatuses.invalidate({ sessionIds: commandLeadSessionIds }),
        utils.thumbtackLead.listNative.invalidate(),
      ]);
      showNotice(`${lead.name} was unbooked.`);
    } catch (error) {
      setOptimisticUnbookedSessions((current) => {
        const { [lead.sessionId!]: _removed, ...next } = current;
        return next;
      });
      showNotice(error instanceof Error ? `Unbook failed: ${error.message}` : "Unbook failed.");
    } finally {
      setOptimisticUnbookedSessions((current) => {
        const { [lead.sessionId!]: _removed, ...next } = current;
        return next;
      });
    }
  }, [commandLeadSessionIds, showNotice, unbookLeadMutation, utils]);
  const confirmLeadBooked = useCallback(async () => {
    if (!leadBookingDraft) return;
    const amountText = leadBookingDraft.amount.trim().replace(/[$,\s]/g, "");
    if (!/^\d+$/.test(amountText) || Number(amountText) <= 0 || !Number.isSafeInteger(Number(amountText))) {
      setLeadBookingDraft((current) => current ? { ...current, error: "Enter a whole-dollar amount greater than $0." } : current);
      return;
    }
    const lead = leadBookingDraft.lead;
    const bookedAmount = Number(amountText);
    setLeadBookingDraft(null);
    await markLeadBookedFromQueue(lead, bookedAmount);
  }, [leadBookingDraft, markLeadBookedFromQueue]);
  // The card's phone button and the details panel's "Test office bridge" both start the office bridge (as in Command Chat,
  // where callLeadMutation is the same mutation as testBridgeMutation).
  const callLead = useCallback(async (lead: CommandLead) => {
    if (!lead.phone || testBridgeMutation.isPending) return;
    try {
      await testBridgeMutation.mutateAsync({ leadPhone: lead.phone, leadName: lead.name, sessionId: lead.sessionId });
      showNotice(`Office bridge started for ${lead.name}.`);
    } catch (error) {
      showNotice(error instanceof Error ? `Call could not be started: ${error.message}` : "Call could not be started.");
    }
  }, [showNotice, testBridgeMutation]);
  const testBridge = useCallback(async (lead: CommandLead) => {
    if (!lead.phone || testBridgeMutation.isPending) return;
    try {
      await testBridgeMutation.mutateAsync({ leadPhone: lead.phone, leadName: lead.name, sessionId: lead.sessionId });
      showNotice(`Office bridge started for ${lead.name}.`);
    } catch (error) {
      showNotice(error instanceof Error ? `Office bridge could not start: ${error.message}` : "Office bridge could not start.");
    }
  }, [showNotice, testBridgeMutation]);

  // ── Text conversation: the same Command Chat conversation panel (with the Claude first-text draft for leads) ──
  const [selectedLeadCardPhone, setSelectedLeadCardPhone] = useState<string | null>(null);
  const [selectedLeadCardDraft, setSelectedLeadCardDraft] = useState<{ scenario: string; jobContext: string } | null>(null);
  const [selectedLeadCardSnapshot, setSelectedLeadCardSnapshot] = useState<CommandLead | null>(null);
  const openText = useCallback((lead: CommandLead) => {
    const phone = normalizedLeadPhone(lead.phone);
    const inboxConversation = phone
      ? smsInbox.find((conversation) => normalizedLeadPhone(conversation.leadPhone) === phone)
      : smsInbox.find((conversation) => lead.sessionId !== null && conversation.id === lead.sessionId);
    if (!inboxConversation && !lead.phone) {
      showNotice("A Command Chat text conversation is not available for this lead yet.");
      return;
    }
    setSelectedLeadCardPhone(lead.phone);
    setSelectedLeadCardSnapshot(lead);
    setSelectedLeadCardDraft(lead.sourceLabel === "Thumbtack" ? {
      scenario: `${THUMBTACK_FIRST_RESPONSE_PROMPT}\n\nThumbtack lead:\n${buildThumbtackLeadDraftContext(lead)}`,
      jobContext: buildThumbtackLeadDraftContext(lead),
    } : null);
    // Same placeholder as Command Chat (the type cast only; the fields are identical).
    setSelectedSmsConversation(inboxConversation ?? ({
      id: lead.sourceLabel === "Thumbtack" && phone ? 0 : lead.sessionId ?? 0,
      leadName: lead.name,
      leadPhone: lead.phone,
      leadSource: lead.sourceLabel === "Thumbtack" ? "thumbtack" : null,
      lastMessageText: null,
      lastMsgTs: null,
      lastMessageTs: null,
      lastSenderRole: null,
      hasUnanswered: false,
      aiSummary: null,
      personType: "customer",
      lastInboundPhoneNumberId: null,
    } as SmsInboxConversation));
  }, [showNotice, smsInbox]);
  const closeText = useCallback(() => {
    setSelectedSmsConversation(null);
    setSelectedLeadCardPhone(null);
    setSelectedLeadCardDraft(null);
    setSelectedLeadCardSnapshot(null);
  }, []);
  const textSessionResolved = useCallback((sessionId: number) => {
    setSelectedLeadCardPhone(null);
    setSelectedLeadCardDraft(null);
    setSelectedLeadCardSnapshot(null);
    setSelectedSmsConversation((current) => current ? { ...current, id: sessionId } : current);
  }, []);
  const conversationLead = useMemo(
    () => selectedSmsConversation ? leadForConversation(selectedSmsConversation, allLeads) : null,
    [allLeads, selectedSmsConversation],
  );
  const [todayDateStr] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }));

  return {
    isAuthenticated, callerName, leadsLoading, leadsError, retryLeads,
    // Same caller id Command Chat gives its customer-task provider (the text panel needs it).
    callerId: agentMe ? String((agentMe as { id: number | string }).id) : "",
    leads: leadQueueLeads, board: leadBoard, smsInbox,
    refreshBoard: () => { void utils.leadBoard.board.invalidate(); void utils.opsChat.getLeadSessionStatuses.invalidate(); },
    notice, showNotice, clearNotice: () => setNotice(""),
    claimPending: claimCommandLead.isPending || unclaimCommandLead.isPending,
    bookingPending: markLeadBookedMutation.isPending || unbookLeadMutation.isPending,
    callPending: testBridgeMutation.isPending,
    claimLead, unclaimLead, requestLeadBooked, unbookLead, callLead, testBridge, openText,
    leadBookingDraft,
    setBookingAmount: (amount: string) => setLeadBookingDraft((current) => current ? { ...current, amount, error: "" } : current),
    cancelBooking: () => setLeadBookingDraft(null),
    confirmLeadBooked,
    text: selectedSmsConversation ? {
      conversation: selectedSmsConversation, conversations: smsInbox, callerName,
      callerPhotoUrl: (profile as { photoUrl?: string | null } | undefined)?.photoUrl ?? null,
      photoMap: ((photosData as { photos?: Record<string, string | null> } | undefined)?.photos ?? {}),
      businessDate: todayDateStr, leadCardPhone: selectedLeadCardPhone, leadDraft: selectedLeadCardDraft,
      leadCardSnapshot: selectedLeadCardSnapshot, lead: conversationLead,
    } : null,
    closeText, textSessionResolved,
  };
}
