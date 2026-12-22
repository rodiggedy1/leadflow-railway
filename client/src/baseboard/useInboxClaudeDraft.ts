/* Baseboard Inbox — "Get Claude draft" (owner, 2026-12-17: same box as Command chat's text conversation).
   Everything below is copied from SmsConversationDrawer in client/src/pages/CommandChatExactLive.tsx, ordinary text
   replies only (the Inbox has no lead cards, so Command chat's first-lead mode never applies here). The guards are
   unchanged: a draft is only offered for the latest saved customer text on the line it arrived on, it is dropped when
   the customer, line or incoming text changes, and only an explicit "Use reply" marks the sent text as a Claude draft.
   server/baseboardInboxParity.test.ts keeps these lines identical to Command chat's. */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { trpc } from "@/lib/trpc";
import { getCsInboxReplyPhoneNumberIdForSelectedConversation } from "@shared/csInboxPhoneNumberRouting";
import { claudeSmsAlternativeGenerateInputSchema, claudeSmsAlternativeResultSchema, type ClaudeSmsAlternativeGenerateInput, type ClaudeSmsAlternativeResult } from "@shared/claudeSmsAlternative";
import { claudeDraftSourceSchema, type ClaudeDraftSource } from "@shared/smsSenderProvenance";

type SmsInboxMessage = {
  role: string;
  content: string;
  ts?: number;
  opMsgId?: string;
  openPhoneId?: string;
  openPhoneMessageId?: string;
  providerMessageId?: string;
  metadata?: { opMsgId?: string; openPhoneId?: string; openPhoneMessageId?: string; providerMessageId?: string };
};
/** The same fields Command chat reads from its conversation list (leads.listCsInbox returns them too). */
export type ClaudeDraftConversation = {
  id: number;
  leadPhone: string | null;
  personType: "team" | "customer";
  lastInboundPhoneNumberId: string | null;
  lastSenderRole: string | null;
  lastMessageTs: number | null;
  lastMessageText: string | null;
};

function normalizedLeadPhone(value: string | null) {
  return value?.replace(/\D/g, "").slice(-10) || "";
}

// Only explicit, verified Use reply selects assistance. No text/history inference.
export function createSmsDraftAttributionController() {
  let targetKey = "";
  let source: ClaudeDraftSource | null = null;
  return {
    target(next: string) { if (next !== targetKey) { targetKey = next; source = null; } },
    select(candidate: unknown, target: string) {
      const parsed = claudeDraftSourceSchema.safeParse(candidate);
      source = target === targetKey && parsed.success ? parsed.data : null;
    },
    clear() { source = null; },
    edit(value: string) { if (!value.trim()) source = null; },
    beforeReplace(value: string, start: number | null, end: number | null) {
      if (value.length > 0 && start === 0 && end === value.length) source = null;
    },
    forSend(target: string): ClaudeDraftSource | null { return target === targetKey ? source : null; },
  };
}

export function useInboxClaudeDraft<C extends object>({ conversation, liveClaudeConversation, routingConversation, routingConversations, detail, setDraft, smsComposerRef }: {
  conversation: ClaudeDraftConversation | null;
  liveClaudeConversation: ClaudeDraftConversation | null;
  /** The Inbox's own conversation objects, passed to the same reply-line rule its Send button uses. */
  routingConversation: C | null;
  routingConversations: C[];
  detail: { sessionId?: number; leadPhone?: string | null; messageHistory?: string | null } | null | undefined;
  setDraft: (value: string) => void;
  smsComposerRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const smsDraftAttributionRef = useRef<ReturnType<typeof createSmsDraftAttributionController> | null>(null);
  if (!smsDraftAttributionRef.current) smsDraftAttributionRef.current = createSmsDraftAttributionController();
  const smsDraftAttribution = smsDraftAttributionRef.current;
  const [claudeDraftPending, setClaudeDraftPending] = useState(false);
  const [claudeDraft, setClaudeDraft] = useState<{ result: ClaudeSmsAlternativeResult & { kind: "sms_reply" }; scopeKey: string; epoch: number } | null>(null);
  const [claudeDraftError, setClaudeDraftError] = useState("");
  const claudeDraftBusyRef = useRef<ClaudeSmsAlternativeGenerateInput | null>(null);
  const claudeDraftScopeRef = useRef({ key: "", epoch: 0 });
  const claudeInvalidatedPendingRef = useRef(false);
  const claudeDraftMountedRef = useRef(true);
  const leadCardPhone: string | null = null;
  const claudeInitialLeadMode = false;
  const isTeamConversation = conversation?.personType === "team";

  // Only original saved turns may identify the request; never the sorted display
  // messages, optimistic outgoing messages, or an ID synthesized from a timestamp.
  const claudeInbound = useMemo(() => {
    try {
      const history: unknown = JSON.parse(detail?.messageHistory ?? "[]");
      if (!Array.isArray(history)) return null;
      const latest = [...history as SmsInboxMessage[]].reverse().find((message) => message && message.role === "user");
      if (!latest) return null;
      const ids = Array.from(new Set([latest, latest.metadata].flatMap((message) => message
        ? [message.opMsgId, message.openPhoneId, message.openPhoneMessageId, message.providerMessageId] : [])
        .filter((id): id is string => typeof id === "string" && Boolean(id.trim()))));
      return ids.length === 1 ? { providerMessageId: ids[0], ts: latest.ts, content: latest.content } : null;
    } catch { return null; }
  }, [detail?.messageHistory]);
  const live = liveClaudeConversation ?? conversation;
  const claudeReceivingPhoneNumberId = live?.lastInboundPhoneNumberId ?? conversation?.lastInboundPhoneNumberId ?? null;
  const claudeSenderPhoneNumberId = routingConversation ? getCsInboxReplyPhoneNumberIdForSelectedConversation(routingConversation as never, routingConversations as never) : undefined;
  const conversationId = conversation?.id ?? 0;
  // This scope deliberately excludes incoming turns/history: edits to a selected
  // draft remain assisted until the customer/phone/receiving line changes.
  const smsDraftTargetKey = JSON.stringify([conversationId, conversation?.personType,
    normalizedLeadPhone(conversation?.leadPhone ?? null), normalizedLeadPhone(leadCardPhone ?? null),
    normalizedLeadPhone(live?.leadPhone ?? null), normalizedLeadPhone(detail?.leadPhone ?? conversation?.leadPhone ?? null),
    detail?.sessionId ?? conversationId, claudeReceivingPhoneNumberId, claudeSenderPhoneNumberId]);
  smsDraftAttribution.target(smsDraftTargetKey);
  const claudeOrdinaryDraftVisible = Boolean(conversation) && !isTeamConversation && conversationId > 0 && !leadCardPhone;
  const claudeOrdinaryDraftEligible = claudeOrdinaryDraftVisible && detail?.sessionId === conversationId
    && detail?.leadPhone === conversation?.leadPhone && Boolean(claudeInbound)
    && typeof claudeReceivingPhoneNumberId === "string" && Boolean(claudeReceivingPhoneNumberId.trim())
    && claudeReceivingPhoneNumberId === claudeSenderPhoneNumberId
    && !(live?.lastSenderRole === "user" && (
      (live.lastMessageTs != null && claudeInbound?.ts != null && live.lastMessageTs > claudeInbound.ts)
      || (live.lastMessageText != null && live.lastMessageText !== claudeInbound?.content?.slice(0, 255))));
  const claudeDraftVisible = claudeOrdinaryDraftVisible;
  const claudeDraftEligible = claudeOrdinaryDraftEligible;
  // Bind to request identity/context, not poll-only bookkeeping, full card
  // status, JSON formatting, or older sibling turns in ordinary SMS responses.
  const claudeScopeKey = JSON.stringify([conversationId, normalizedLeadPhone(conversation?.leadPhone ?? null), conversation?.personType,
    normalizedLeadPhone(leadCardPhone ?? null), claudeInitialLeadMode, claudeDraftEligible,
    claudeReceivingPhoneNumberId, claudeSenderPhoneNumberId,
    [detail?.sessionId, normalizedLeadPhone(detail?.leadPhone ?? null), claudeInbound, claudeReceivingPhoneNumberId,
      claudeSenderPhoneNumberId, live?.lastMessageTs, live?.lastMessageText, live?.lastSenderRole]]);
  // Invalidate synchronously, before effects, so a late response or old button
  // callback cannot use a draft after switching customer, line, or incoming turn.
  if (claudeDraftScopeRef.current.key !== claudeScopeKey) {
    if (claudeDraftBusyRef.current) claudeInvalidatedPendingRef.current = true;
    claudeDraftScopeRef.current = { key: claudeScopeKey, epoch: claudeDraftScopeRef.current.epoch + 1 };
  }
  const claudeDraftScope = claudeDraftScopeRef.current;
  const claudeAlternative = trpc.madison.claudeAlternative.generate.useMutation();
  useEffect(() => {
    const invalidatedPending = claudeInvalidatedPendingRef.current;
    claudeInvalidatedPendingRef.current = false;
    // The underlying request may finish later; detach it so an explicit retry
    // is possible, and its success/error/finally cannot overwrite a newer call.
    claudeDraftBusyRef.current = null;
    setClaudeDraftPending(false);
    setClaudeDraft(null);
    setClaudeDraftError((previous) => invalidatedPending
      ? "Lead or conversation details changed while Claude was drafting. Your reply is unchanged. Get Claude draft again to retry."
      : previous.includes("Get Claude draft again to retry.") ? previous : "");
  }, [claudeScopeKey]);
  useEffect(() => {
    claudeDraftMountedRef.current = true;
    return () => {
      claudeDraftMountedRef.current = false;
      claudeDraftScopeRef.current = { key: "", epoch: claudeDraftScopeRef.current.epoch + 1 };
      claudeDraftBusyRef.current = null;
    };
  }, []);
  const generateClaudeDraft = async () => {
    // The ref coalesces repeated clicks before React renders the busy state. It
    // keeps this deliberate request's UUID until completion; there is no retry.
    if (claudeDraftBusyRef.current || !claudeDraftEligible
      || claudeDraftScopeRef.current !== claudeDraftScope) return;
    const parsed = claudeSmsAlternativeGenerateInputSchema.safeParse({ sessionId: conversationId,
      providerMessageId: claudeInbound?.providerMessageId, receivingPhoneNumberId: claudeReceivingPhoneNumberId,
      requestId: crypto.randomUUID() });
    if (!parsed.success) return;
    const request = parsed.data;
    const isCurrent = () => claudeDraftMountedRef.current && claudeDraftScopeRef.current === claudeDraftScope
      && claudeDraftBusyRef.current === request;
    claudeDraftBusyRef.current = request;
    setClaudeDraftPending(true);
    setClaudeDraft(null);
    setClaudeDraftError("");
    try {
      const response = claudeSmsAlternativeResultSchema.safeParse(await claudeAlternative.mutateAsync(request));
      if (!isCurrent()) return;
      if (!response.success || response.data.requestId !== request.requestId || response.data.sessionId !== request.sessionId
        || response.data.providerMessageId !== request.providerMessageId || response.data.receivingPhoneNumberId !== request.receivingPhoneNumberId
        || !response.data.replyText.trim()) {
        setClaudeDraftError("Claude draft could not be verified. Your reply is unchanged.");
        return;
      }
      setClaudeDraft({ result: { ...response.data, kind: "sms_reply" }, scopeKey: claudeDraftScope.key, epoch: claudeDraftScope.epoch });
    } catch {
      if (isCurrent()) setClaudeDraftError("Claude draft is unavailable. You can continue with your reply.");
    } finally {
      if (claudeDraftBusyRef.current === request) {
        claudeDraftBusyRef.current = null;
        if (claudeDraftMountedRef.current) setClaudeDraftPending(false);
      }
    }
  };
  const currentClaudeDraft = claudeDraft && claudeDraft.scopeKey === claudeScopeKey
    && claudeDraft.epoch === claudeDraftScope.epoch ? claudeDraft.result : null;
  const allowClaudeUse = Boolean(currentClaudeDraft && claudeDraftEligible && !claudeDraftPending
    && currentClaudeDraft.sessionId === conversationId && currentClaudeDraft.providerMessageId === claudeInbound?.providerMessageId
    && currentClaudeDraft.receivingPhoneNumberId === claudeReceivingPhoneNumberId
    && currentClaudeDraft.receivingPhoneNumberId === claudeSenderPhoneNumberId);
  const useClaudeReply = () => {
    if (!allowClaudeUse || !currentClaudeDraft || claudeDraftBusyRef.current
      || claudeDraftScopeRef.current !== claudeDraftScope
      || (routingConversation && currentClaudeDraft.receivingPhoneNumberId !== getCsInboxReplyPhoneNumberIdForSelectedConversation(routingConversation as never, routingConversations as never))) return;
    smsDraftAttribution.select({ requestId: currentClaudeDraft.requestId, kind: currentClaudeDraft.kind }, smsDraftTargetKey);
    setDraft(currentClaudeDraft.replyText);
    setClaudeDraft(null);
    smsComposerRef.current?.focus();
  };

  return {
    visible: claudeDraftVisible,
    eligible: claudeDraftEligible,
    pending: claudeDraftPending,
    error: claudeDraftError,
    current: currentClaudeDraft,
    allowUse: allowClaudeUse,
    generate: () => void generateClaudeDraft(),
    use: useClaudeReply,
    discard: () => setClaudeDraft(null),
    /** The Claude draft a send should carry (only after "Use reply" on this conversation and line). */
    forSend: () => smsDraftAttribution.forSend(smsDraftTargetKey),
    /** Any other way the reply box is filled or emptied ends the Claude-draft marking, as in Command chat. */
    clear: () => smsDraftAttribution.clear(),
    /** Instant send (owner-approved 2026-12-22): a Claude draft that couldn't be sent goes back in the box still marked. */
    restore: (source: unknown) => smsDraftAttribution.select(source, smsDraftTargetKey),
    composer: {
      onBeforeInput: (event: { currentTarget: HTMLTextAreaElement }) => smsDraftAttribution.beforeReplace(event.currentTarget.value, event.currentTarget.selectionStart, event.currentTarget.selectionEnd),
      onPaste: (event: { currentTarget: HTMLTextAreaElement }) => smsDraftAttribution.beforeReplace(event.currentTarget.value, event.currentTarget.selectionStart, event.currentTarget.selectionEnd),
      onCut: (event: { currentTarget: HTMLTextAreaElement }) => smsDraftAttribution.beforeReplace(event.currentTarget.value, event.currentTarget.selectionStart, event.currentTarget.selectionEnd),
      onEdit: (value: string) => smsDraftAttribution.edit(value),
      onKeyDown: (event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; currentTarget: HTMLTextAreaElement }) => {
        if (event.key === "Backspace" || event.key === "Delete" || (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey)) {
          smsDraftAttribution.beforeReplace(event.currentTarget.value, event.currentTarget.selectionStart, event.currentTarget.selectionEnd);
        }
      },
    },
  };
}
