import { LEAD_SOUND_ON } from "@/lib/alertSounds";
import { Fragment, FormEvent, createContext, memo, type CSSProperties, type ReactNode, type UIEvent, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import CommandChatEmailDetail from "./CommandChatEmailDetail";
import { BoardEmailPanel } from "@/baseboard/BoardEmailPanel";
import { NewSiteSwitchButton, NewSiteSwitchPopup } from "@/components/NewSiteSwitch";
import {
  Activity,
  AlertTriangle,
  AudioLines,
  Bell,
  BellOff,
  BellRing,
  BarChart3,
  CalendarClock,
  CalendarDays,
  CarFront,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleDot,
  CircleDollarSign,
  ClipboardList,
  Copy,
  ExternalLink,
  Eye,
  Heart,
  Headphones,
  Home,
  ImageOff,
  MapPin,
  Mail,
  MessageCircle,
  Loader2,
  Megaphone,
  MessageSquare,
  MessageSquareText,
  Mic,
  Paperclip,
  Pencil,
  Phone,
  PhoneCall,
  Pin,
  Play,
  Reply,
  Plus,
  RefreshCw,
  Send,
  Search,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Users,
  X,
  Zap,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { TeamAvailabilityButton } from "./CommandChatTeamAvailability";
import { proxyRecordingUrl } from "@/lib/utils";
import { useOpsStream } from "@/hooks/useOpsStream";
import { liveRefresh, signalMayChangeThread } from "@/baseboard/liveRefresh";
import { LIVE_BOARD_AWAY_CATCH_UP_MS, LIVE_BOARD_SAFETY_CHECK_MS, forgetFeedVersions, refreshChannelFeed, useLiveBoardUpdates } from "@/lib/liveBoardUpdates";
import { useNotificationSound } from "@/hooks/useNotificationSound";
import { useTabLeader } from "@/hooks/useTabLeader";
import { IssueEngineOverlay } from "@/components/IssueEngineOverlay";
import AllThreadsPanel from "@/components/AllThreadsPanel";
import { StaffCallLayer } from "@/components/StaffCalls";
import { MentionAlertLayer } from "@/components/MentionAlerts";
import { OPEN_MENTION_EVENT, type OpenMentionDetail } from "@/lib/mentionAlertsModel";
import { ChatDeletedBody, ChatEditedMark, ChatMessageChangeTools, ChatMessageEditor, CommandChatSlackProvider, DirectMessageList, DirectMessagePanel, TeamChatSearchPanel, channelDesktopAlerts, chatMessageFlags, directMessageDesktopAlerts, firstLine, isMyChatName, useDesktopAlerts, useUnreadTabTitle, type ChatPresence, type TeamChatSearchResult } from "@/components/CommandChatSlack";
import { BOARD_DRAW_MORE, BOARD_DRAW_MORE_AT_PX, BOARD_FIRST_DRAW, boardDrawStart, savedBoardSpot, useBoardOpenPosition } from "@/baseboard/boardScroll";
import { rememberBoardRoutes, rememberedBoardRoutes } from "@/baseboard/boardRouteMemory";
import { BoardScrollPill } from "@/baseboard/BoardScrollPill";
import { newSentText, NOT_SENT_NOTICE, restoreDraft, SEND_STATE_LABEL, sendOutcome, sendStateFor, withSendResult, type SentText } from "@/baseboard/sendingTexts";
import { SAVED_TEAM_CONVERSATIONS, SAVED_TEAM_TEXTS, forgetBoardFeeds, keepAllRows, saveBoardFeed, savedBoardFeed } from "@/baseboard/boardFeedStore";
import { LiveCallDock, LiveCallFaceLabel } from "@/baseboard/LiveCallCard";
import { CHAT_ATTACH_ACCEPT, ChatFileList, ChatMessageLink, ChatTextSegment, CommandChatExtrasProvider, JumpToUnread, PendingAttachment, PinMessageButton, PinsBar, ReactionPicker, ReactionRow, SeenByLine, TeamChatText, TypingLine, UnreadDivider, attachmentOnlyBody, chatAttachmentProblem, firstUnreadMessageId, groupsWithPrevious, isChatFileUrl, mediaFits, useChatAttachmentUpload, useCommandChatExtras, useMentionSuggestions, systemAlertView, threadSummaryText, useTypers, useTypingSender, type ChatPin, type CommandChatExtras } from "@/components/CommandChatSlackExtras";
import { SMS_SEEN_STORAGE_KEY, loadSmsSeenStore, markSmsSeen, newIncomingTexts, unreadSmsIds, type SmsAlertSnapshot } from "@/lib/smsTextAlerts";
import AiConcierge from "@/components/AiConcierge";
import { CommandBoardLayout } from "@/baseboard/CommandBoardLayout";
import { openTextConversation, readOpenText, withoutOpenText, type BoardTextConversation } from "@/baseboard/boardTextsModel";
import { useLocation, useSearch } from "wouter";
import { usePreloadTextHistory } from "@/baseboard/textHistory";
import { phoneKey } from "@/baseboard/boardTasksModel";
import { BoardRouteStrip } from "@/baseboard/BoardRouteStrip";
import { BOARD_TEAMS, boardTeam, roomPlaceholder, teammatePhoto } from "@/baseboard/boardRoom";
import { BoardThreadHeader, JumpToNewest, MentionTextarea, ThreadRepliesDivider, ThreadTeammateLine, threadTitle } from "@/baseboard/BoardThread";
import { threadMembers, threadTeammateEvent, threadTeammateLine } from "@shared/threadTeammates";
import { COMMAND_BOARD_KEY, boardLabel, boardShowsMessage, boardShowsTeamEvent, nameFromMetadata, leadMomentLine, newestOfEachConversation, routeControl, routeFor, routeRequest, type FeedRoutes } from "@/baseboard/boardFeed";
import { LeadCallNotesButton, LeadCallNotesDialog } from "@/components/LeadCallNotes";
import { InstinctCustomerCard } from "@/components/InstinctCustomerCard";
import { InstinctPauseBar } from "@/components/InstinctPauseBar";
import { CompactPaymentRecoveryCard } from "@/components/PaymentRecoveryCard";
import { CompactLaunch27ChangeCard } from "@/components/Launch27ChangeCard";
import { FOUND_LEAD_HINT, FOUND_LEAD_LABEL, LeadCallHistory, leadClaimRoute, LeadFollowUpStrip, LeadLostUndoBar, combineThumbtackCards, followUpStream, isHiddenBarkLead, leadCardTone, newestFirst, readLeadTabAlertMemory, unlistedLeadId, updateLeadTabAlerts, withoutLostLeads, writeLeadTabAlertMemory, type LeadBoardEntry, type LeadLostUndo, type LeadTabAlertMemory, type UnlistedLeadEntry } from "@/components/LeadFollowUp";
import { useTaskPopupLook } from "@/components/taskPopupLook";
import { transcriptLines } from "@/baseboard/callTranscript";
import { BOARD_PERSONAS, BoardDelivered, feedTime } from "@/baseboard/BoardDelivered";
import { CurrentBoard, boardPoster } from "@/baseboard/boardLead";
import { CardSendBoard, CardSendBox, CardSendHost, cardSendsByCard } from "@/baseboard/CardSends";
import { FollowThroughCards, FollowThroughLine, followThroughByCard, type FollowThroughInfo } from "@/baseboard/followThroughLine";
import { FollowThroughDone, LeadFlowDone } from "@/baseboard/DoneReceipt";
import { leadflowClosed, leadflowFold } from "@/baseboard/leadflowClosed";
import { AiSpark, COMMAND_AI_TEAM, MAYA_FAILED_ACTION, mentionOptions, type AiTeammate } from "@/baseboard/aiTeammates";
import { LockoutCaseCard, lockoutIntro } from "@/baseboard/LockoutCaseCard";
import { EmergencyCaseCard, emergencyIntro } from "@/baseboard/EmergencyCaseCard";
import { agentColor, workingLabel } from "@/baseboard/workingFaces";
import "@/baseboard/working-faces.css";
import { AgentCallResult, agentCallFromMetadata } from "@/baseboard/AgentCallResult";
import { AgentTimers, agentTimersFromMetadata } from "@/baseboard/AgentTimers";
import { CleaningPhotosCard, cleaningPhotosFromMetadata } from "@/baseboard/CleaningPhotos";
import { LeadPipelineCard, LeadPipelineOpener, leadPipelineFromMetadata, type PipelineLeadView } from "@/baseboard/LeadPipelineCard";
import { FollowUpsCard, followUpsFromMetadata } from "@/baseboard/FollowUpsCard";
import { TodaysJobsCard, todaysJobsFromMetadata } from "@/baseboard/TodaysJobsCard";
import { PostWithTables, ReportCard } from "@/baseboard/ReportCard";
import { reportFromMetadata, splitPostTables } from "@/baseboard/reportModel";
import { MoneyDeskCard } from "@/baseboard/MoneyDeskCard";
import { moneyDeskCardFromMetadata } from "@/baseboard/moneyDeskModel";
import { GroupTextCard, groupTextIdFromMetadata } from "@/baseboard/GroupTextCard";
import { InvoicePersonPanel, InvoiceSetupCard, invoiceCardsFromMetadata } from "@/baseboard/InvoiceCards";
import { HandoffChip, HandoffOpenCard } from "@/baseboard/AgentHandoffs";
import { AgentActionLines } from "@/baseboard/AgentActionLines";
import { AgentPostBody } from "@/baseboard/AgentPostBody";
import { AgentDoneMessage } from "@/baseboard/AgentDoneMessage";
import { answerThreadId, paragraphs, postPartsFrom } from "@/baseboard/agentPostModel";
import { CardFold, WrapUpLine } from "@/baseboard/CardFold";
import { MY_HOME_CHANGE, MY_HOME_REQUEST, MyHomeChangeCard, NEW_BOOKING, NewBookingCard, PortalRequestCard, changeCardStatus } from "@/baseboard/BoardChangeCards";
import { readOpenThread, withoutOpenThread } from "@/baseboard/agentHandoffsModel";
import { readOpenMessage, searchResultLink, withoutOpenMessage } from "@/baseboard/boardSearchModel";
import { showBoard } from "@/baseboard/boardNav";
import { mentionPatternFor, readOpenDm, withoutOpenDm } from "@/baseboard/utilityModel";
import { AgentPlanSteps, agentMorningFromMetadata, agentPlanDoneFromMetadata, agentPlanFromMetadata } from "@/baseboard/AgentPlanSteps";
import { AgentLine, AgentNoteLine, BoardCard, BoardPeople, CardButton, CardLink, CardPanel, CardRows, CardSlot, ClaimFoot, DoneLine, HasIt, ReceiptBelow, TextBubbleIcon, firstName as cardFirstName, useBoardCardClaim } from "@/baseboard/BoardCard";
import { BoardLaunch27Card, BoardPaymentCard, launch27CardStatus, paymentCardStatus } from "@/baseboard/BoardSystemCards";
import { systemIntro, teammateReminder } from "@/baseboard/systemIntro";
import { sameDayCardFacts } from "@/baseboard/sameDayCardFacts";
import { AWAY_MS, awayLabel, confirmationReplyThreads, confirmationThreadKey, coveredByTask, taskRefFromMessage } from "@/baseboard/boardHandled";
import { readBoardCardState } from "@shared/boardCardState";
import { SMS_TRANSLATE_MAX_CHARS, looksSpanish } from "@shared/smsTranslate";
import { customerProfileHref, telHref } from "@/baseboard/BoardCustomerButtons";
import { boardDayLabel, callIntroLine, confirmationIntro, displayMentionPattern, displayPhone, visitClock, easternDay, phoneFromKey, superAlertParagraphs, visitDay, visitLine, type ProfileVisit } from "@/baseboard/cardContext";
import { ClaudeCustomerTasksProvider, ClaudeCustomerTasksQueue, ClaudeCustomerTaskStreamCard, ClaudeSmsConversationTasks, customerSmsTaskMessageAnchors, customerTaskIdFromMessage, useHasCustomerTasks, useOptionalCustomerTasks } from "@/components/ClaudeCustomerTasks";
import { CLAUDE_CUSTOMER_TASK_ACTION, type CustomerTask } from "@shared/claudeCustomerTasks";
import { getCsInboxReplyPhoneNumberIdForSelectedConversation } from "@shared/csInboxPhoneNumberRouting";
import { claudeSmsAlternativeGenerateInputSchema, claudeSmsAlternativeResultSchema, type ClaudeSmsAlternativeGenerateInput, type ClaudeSmsAlternativeResult } from "@shared/claudeSmsAlternative";
import { THUMBTACK_FIRST_RESPONSE_PROMPT, buildThumbtackLeadDraftContext, claudeInitialLeadInputSchema, claudeInitialLeadResultSchema, type ClaudeInitialLeadFacts, type ClaudeInitialLeadInput, type ClaudeInitialLeadResult } from "@shared/claudeInitialLead";
import { claudeDraftSourceSchema, reviewedClaudeSmsProvenance, smsSenderLabel, smsSenderProvenanceSchema, type ClaudeDraftSource } from "@shared/smsSenderProvenance";
import "./command-chat-crm-review.css";
import "./command-chat-left-cohesion.css";
import "./command-chat-lead-queue.css";
import "./command-chat-lead-portraits.css";
import "./command-chat-conversation-list.css";
import "./command-chat-palette-balance.css";
import "./command-chat-group-conversation.css";
import "./command-chat-bubble-composition.css";
import "./command-chat-reference-composition.css";
import "./command-chat-header-composition.css";
import "./command-chat-exact-live.css";
import "@/components/sms-reply-box.css";
import { smsCountLabel, smsGroupFlags } from "@/components/smsReplyBox";

type ModalKind = "issue" | "reminder" | "pin" | "booking" | null;
type ChannelKey = "command" | "urgent" | "dispatch" | "general" | "cleaners";
const MAX_MANUAL_BOOKING_DOLLARS = Math.floor(Number.MAX_SAFE_INTEGER / 100);
export type ChannelMessage = {
  id: number;
  ts: number;
  from: string;
  role: "office" | "agent" | "system";
  body: string;
  mediaUrl: string | null;
  quickAction: string | null;
  metadata: string | null;
  replyToId: number | null;
  replyToBody: string | null;
  replyToAuthor: string | null;
  threadParentId: number | null;
  threadParentBody: string | null;
  threadParentFrom: string | null;
  replyCount: number;
  lastReplyAt?: number | null;
  replyAuthors?: string[];
};
const EMPTY_CHANNEL_MESSAGES: ChannelMessage[] = [];

type QuoteReplyTarget = {
  id: number;
  body: string;
  author: string;
};

export type CommandLead = {
  id: number;
  /** Leads Phase A: found by the lead list, not from a chat card. Claim is saved on its conversation (owner-approved 2026-12-15). */
  unlisted?: boolean;
  /** Found Thumbtack card combined with a Thumbtack feed card: the feed card's chat message, which holds its claim. */
  claimMessageId?: number | null;
  sessionId: number | null;
  receivedAt?: number;
  name: string;
  sourceLabel: string;
  detail: string;
  phone: string | null;
  address: string | null;
  claimedBy: string | null;
  isBooked: boolean;
  bookedByAgentName: string | null;
  priceLabel: string | null;
  ts: number;
  queue: "web" | "incoming";
  serviceType: string | null;
  location: string | null;
  requestedDates: string | null;
  bedrooms: string | null;
  bathrooms: string | null;
  homeSize: string | null;
  rooms: string | null;
  propertyType: string | null;
  frequency: string | null;
  extras: string[];
  summary: string | null;
  description: string | null;
  negotiationId: string | null;
  requestId: string | null;
  customerId: string | null;
  category: string | null;
  categoryId: string | null;
  pets: string | null;
  travelPreferences: string[];
  nativeDetails: Array<{ question?: string; answer?: string }>;
  proposedTimes: Array<{ start?: string; end?: string }>;
  status: string | null;
  leadPrice: string | null;
  leadPriceBreakdown: unknown;
  estimate: unknown;
  createdAt: string | null;
  requestReviewLink: string | null;
  refundRequestLink: string | null;
  attachments: unknown[];
  messageId: number | null;
};

export type NativeThumbtackLead = Omit<CommandLead, "id" | "sourceLabel" | "detail" | "priceLabel" | "ts" | "queue">;

type ConfirmationReplyAlert = {
  intent: "cancellation" | "reschedule" | "unclear";
  customerName: string;
  serviceDate: string | null;
  replyText: string;
  replyUrl: string | null;
  /** The customer's phone (from the alert's metadata), for the board card's details and conversation button. */
  phone?: string | null;
};

type IncomingCallHandoff = {
  vapiCallId: string | null;
  callerName: string;
  callerPhone: string | null;
  durationSeconds: number | null;
  outcome: string;
  recordingUrl: string | null;
};

type VoiceCallEvidence = {
  summary: string | null;
  /** Not in the initial call list; loaded on demand when the call's details are opened. */
  transcript: string | null;
  hasTranscript: boolean;
  endedReason: string | null;
  recordingUrl: string | null;
};

export type SmsInboxConversation = {
  id: number;
  leadName: string | null;
  leadPhone: string | null;
  leadSource: string | null;
  lastMessageText: string | null;
  lastMsgTs: number | null;
  lastMessageTs: number | null;
  lastSenderRole: string | null;
  hasUnanswered: boolean;
  aiSummary: string | null;
  personType: "team" | "customer";
  /** The team's own name from its active cleaner profile (team texts only; owner-approved 2026-12-19). */
  teamName?: string | null;
  lastInboundPhoneNumberId: string | null;
  receivedAt: number;
  calledAt: number | null;
};

type SmsInboxMessage = {
  role: string;
  content: string;
  ts?: number;
  senderName?: string;
  opMsgId?: string;
  openPhoneId?: string;
  openPhoneMessageId?: string;
  providerMessageId?: string;
  metadata?: { opMsgId?: string; openPhoneId?: string; openPhoneMessageId?: string; providerMessageId?: string };
  smsProvenance?: unknown;
  // Photos in texts (owner-approved 2026-12-12): saved as `media`, or `mediaUrls` on a new number's first text.
  media?: unknown;
  mediaUrls?: unknown;
};

type QuoteAssistantFields = {
  bedrooms: string | null;
  bathrooms: string | null;
  serviceType: string | null;
  condition: number | null;
  extras: Array<{ id: string; quantity: number }> | null;
  extrasConfirmed?: boolean;
  customPriceDollars?: string;
};

const QUOTE_EXTRA_OPTIONS = [
  ["inside-cabinets", "Inside Cabinets"],
  ["inside-fridge", "Inside Fridge"],
  ["inside-oven", "Inside Oven"],
  ["interior-windows", "Interior Windows"],
  ["basement", "Basement"],
  ["organizing-hour", "Organizing"],
  ["laundry-load", "Laundry"],
  ["wipe-walls-room", "Wipe Walls"],
  ["sweep-garage", "Sweep Garage"],
] as const;

const QUOTE_EXTRA_ICONS: Record<string, string> = {
  "inside-cabinets": "🗄️",
  "inside-fridge": "🧊",
  "inside-oven": "🍳",
  "interior-windows": "🪟",
  basement: "🏠",
  "organizing-hour": "🧺",
  "laundry-load": "🧺",
  "wipe-walls-room": "🧽",
  "sweep-garage": "🚗",
};

type EmailInboxThread = {
  threadId: string;
  senderName: string | null;
  senderEmail: string | null;
  subject: string;
  snippet: string;
  lastMessageAt: number;
  messageCount: number;
  isUnread: boolean;
};


/** A department board's chat channel (server/boardRooms.ts BOARD_ROOM_KEYS). */
type BoardRoomChannel = import("@trpc/server").inferRouterInputs<import("../../../server/routers").AppRouter>["opsChat"]["boardReadState"]["channel"];

type TeamSmsStreamEvent = {
  id: string;
  sessionId: number;
  name: string;
  body: string;
  ts: number;
};

/** Baseboard Sales board: a lead that needs someone now, introduced by the board's AI lead (owner, 2026-12-18). */
type LeadMoment = { lead: CommandLead; reason: string; followUpReason: string | null };
type CommandTimelineEntry =
  | { kind: "internal"; id: string; ts: number; message: ChannelMessage }
  | { kind: "team-sms"; id: string; ts: number; event: TeamSmsStreamEvent }
  | { kind: "lead-moment"; id: string; ts: number; moment: LeadMoment };

type VoiceCallerIdentity = {
  callerName: string | null;
  callerPhone: string | null;
};

const CHANNELS: Array<{ key: ChannelKey; label: string; icon: string; tone: string }> = [
  { key: "command", label: "MIB Command", icon: "✦", tone: "neutral" },
  { key: "urgent", label: "Urgent", icon: "!", tone: "amber" },
  { key: "dispatch", label: "Dispatch / Today", icon: "#", tone: "blue" },
  { key: "general", label: "General", icon: "#", tone: "neutral" },
  { key: "cleaners", label: "Team updates", icon: "#", tone: "teal" },
];

const ISSUE_TYPES = [
  ["internal_task", "Internal task"],
  ["access_problem", "Access problem"],
  ["late_team", "Team late"],
  ["refund_request", "Refund request"],
  ["payment_problem", "Payment problem"],
  ["other", "Other"],
] as const;

const AWAY_STATUSES = [
  { key: "away_sec", label: "Away for a sec", sub: "Quick break", emoji: "☕", tone: "amber" },
  { key: "lunch", label: "Lunch break", sub: "Quick munch", emoji: "🍔", tone: "green" },
  { key: "back15", label: "Back in 15", sub: "Short defined break", emoji: "⏰", tone: "indigo" },
  { key: "eod", label: "Signing off", sub: "End of day", emoji: "🌙", tone: "blue" },
] as const;
type AwayStatus = (typeof AWAY_STATUSES)[number]["key"] | null;
const HIDDEN_COMMAND_QUICK_ACTIONS = [
  "new_lead",
  "escalation_nudge",
  "call_summary",
  "call_ended",
  "call_debrief",
  "missed_call",
  "madison_sms_draft",
  "madison_email_draft",
  "madison_auto_sent",
] as const;
const CUSTOMER_PORTRAITS = [
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/gUCwvRBUvWDZUkGx.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/ypcLWxzXhQzCCWcC.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/DOtabpUhLIcbLXur.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/CucZtKJOfkDlJvMg.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/bCfFsxIPapKjJReA.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/bvdqcqtPZSJhgtqq.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/VjRgwvLUkGAKxnVA.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/qRwiNDAHRQQTxPbz.png",
] as const;
const VOICE_HANDOFF_BARS = [42, 78, 57, 88, 49, 68, 91, 61, 76, 45, 70, 83, 54, 66, 79, 51, 87, 47, 72, 59, 82, 53, 74, 64, 46, 77, 55, 84, 50, 69, 80, 58, 73, 48, 86, 62, 75, 56, 81, 52, 67, 89, 60, 74, 44, 65, 78, 54, 71, 46, 63, 80, 52, 68, 43, 75, 57, 82, 48, 65] as const;

function initials(value: string) {
  return value.split(/\s+/).filter(Boolean).map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "MI";
}

export function formatTime(value: number) {
  const date = new Date(value);
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function formatRelative(value: number) {
  const delta = Math.max(0, Date.now() - value);
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return dateLabel(value);
}

function taskConversation(task: Extract<CustomerTask, { sessionId: number }>, inbox: readonly SmsInboxConversation[]): SmsInboxConversation | null {
  if (!Number.isSafeInteger(task.sessionId) || task.sessionId <= 0) return null;
  const exact = inbox.find((conversation) => conversation.id === task.sessionId);
  if (exact) return exact;
  // View descriptor only: the existing drawer reads this exact stored session.
  return {
    id: task.sessionId, leadName: task.customerName, leadPhone: task.customerPhone,
    leadSource: null, lastMessageText: null, lastMsgTs: null, lastMessageTs: null,
    lastSenderRole: null, hasUnanswered: false, aiSummary: null, personType: "customer",
    lastInboundPhoneNumberId: task.receivingPhoneNumberId, receivedAt: task.receivedAt, calledAt: null,
  };
}

export function formatPhoneDisplay(value: string) {
  const digits = value.replace(/\D/g, "");
  const local = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return local.length === 10 ? `(${local.slice(0, 3)}) ${local.slice(3, 6)}-${local.slice(6)}` : value;
}

function quoteAssistantLeadFacts(lead: CommandLead | null) {
  if (!lead) return "";
  return [
    `Name: ${lead.name}`,
    lead.serviceType && `Service: ${lead.serviceType}`,
    lead.bedrooms && `Bedrooms: ${lead.bedrooms}`,
    lead.bathrooms && `Bathrooms: ${lead.bathrooms}`,
    lead.propertyType && `Property type: ${lead.propertyType}`,
    lead.frequency && `Frequency: ${lead.frequency}`,
    lead.extras.length ? `Extras: ${lead.extras.join(", ")}` : null,
    lead.address && `Address: ${lead.address}`,
    lead.summary && `Summary: ${lead.summary}`,
    lead.description && `Description: ${lead.description}`,
    lead.detail && `Lead details: ${lead.detail}`,
  ].filter((value): value is string => Boolean(value)).join("\n");
}

export function firstName(value: string | null) {
  return value?.trim().split(/\s+/)[0] || "Claimed";
}

function nextQuoteDate() {
  const today = new Date();
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function quoteServiceId(value: string | null): "standard" | "deep" | "moveout" {
  const normalized = value?.toLowerCase() ?? "";
  if (normalized.includes("deep")) return "deep";
  if (normalized.includes("move")) return "moveout";
  return "standard";
}

function quoteHomeType(value: string | null): "House" | "Apartment" | "Townhome" | "Condo" {
  const normalized = value?.toLowerCase() ?? "";
  if (normalized.includes("apartment") || normalized.includes("flat")) return "Apartment";
  if (normalized.includes("town")) return "Townhome";
  if (normalized.includes("condo")) return "Condo";
  return "House";
}

function quoteRequestedTime(lead: CommandLead | null) {
  const proposed = lead?.proposedTimes?.[0]?.start;
  if (proposed) {
    const parsed = new Date(proposed);
    if (!Number.isNaN(parsed.getTime())) {
      const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", hour12: false }).formatToParts(parsed);
      const hour = Number(parts.find((part) => part.type === "hour")?.value);
      if (Number.isFinite(hour) && hour >= 7 && hour < 20) {
        return new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(parsed);
      }
    }
  }
  return "10:30";
}

export function dateLabel(value: number) {
  return new Date(value).toLocaleDateString([], { month: "short", day: "numeric" });
}

function scheduleTimeLabel(value: string | number | null) {
  if (value == null) return "Time pending";
  const time = typeof value === "number" ? value : new Date(value).getTime();
  if (!Number.isFinite(time)) return "Time pending";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(time));
}

function teamRouteStatusLabel(status: string | null | undefined) {
  switch (status) {
    case "on_the_way": return "On the way";
    case "arrived": return "Arrived";
    case "running_late": return "Running late";
    case "in_progress": return "In progress";
    case "completed": return "Completed";
    case "issue_at_property": return "Issue at property";
    default: return "Scheduled";
  }
}

function teamRouteStatusClass(status: string | null | undefined) {
  switch (status) {
    case "on_the_way": return "is-on-the-way";
    case "arrived": return "is-arrived";
    case "running_late": return "is-running-late";
    case "in_progress": return "is-in-progress";
    case "completed": return "is-completed";
    case "issue_at_property": return "is-issue";
    default: return "is-scheduled";
  }
}

function TeamRouteStatusIcon({ status }: { status: string | null | undefined }) {
  switch (status) {
    case "on_the_way": return <CarFront aria-hidden="true" />;
    case "completed": return <CircleCheck aria-hidden="true" />;
    case "arrived": return <MapPin aria-hidden="true" />;
    case "running_late": return <AlertTriangle aria-hidden="true" />;
    case "in_progress": return <Activity aria-hidden="true" />;
    case "issue_at_property": return <AlertTriangle aria-hidden="true" />;
    default: return <CalendarClock aria-hidden="true" />;
  }
}

function teamRouteEtaLabel(status: string | null | undefined, etaTimestamp: number | null | undefined) {
  if (status !== "on_the_way" || etaTimestamp == null) return null;
  return `ETA ${scheduleTimeLabel(etaTimestamp)}`;
}

function mediaUrls(value: string | null) {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [value];
  }
}

// Photos in texts (owner-approved 2026-12-12). A saved text keeps the links to its pictures under `media`
// (or `mediaUrls` on the very first text from a new number). Only web links are shown, each once.
function smsMessageMedia(message: { media?: unknown; mediaUrls?: unknown }): string[] {
  const links = [message.media, message.mediaUrls].flatMap(value => Array.isArray(value) ? value : [])
    .filter((value): value is string => typeof value === "string").map(value => value.trim())
    .filter(value => /^https?:\/\//i.test(value));
  return Array.from(new Set(links));
}

function smsMediaIsVideo(url: string) {
  return /\.(mp4|m4v|mov|webm|3gp)(?:[?#]|$)/i.test(url);
}

// Same rule as the SMS page: our own storage and the recording service go through the media proxy.
function smsMediaDisplayUrl(url: string) {
  return url.includes(".r2.dev/") || url.includes("r2.cloudflarestorage.com") || url.includes("storage.vapi.ai")
    ? `/api/media-proxy?url=${encodeURIComponent(url)}`
    : url;
}

function commandAttachmentUrl(url: string) {
  return url.includes(".r2.dev/") ? `/api/media-proxy?url=${encodeURIComponent(url)}` : url;
}

function commandPresenceStatus(agent: { lastSeenAt: number | null; awayStatus: string | null; onCallSince: number | null }, now: number) {
  if (agent.onCallSince) return "on-call" as const;
  if (agent.awayStatus) return "away" as const;
  if (!agent.lastSeenAt) return "offline" as const;
  const inactiveMinutes = Math.floor((now - agent.lastSeenAt) / 60_000);
  if (inactiveMinutes <= 2) return "online" as const;
  if (inactiveMinutes <= 15) return "away" as const;
  return "offline" as const;
}

export function customerPortraitFor(value: string) {
  const total = Array.from(value).reduce((sum, character) => sum + character.charCodeAt(0), 0);
  return CUSTOMER_PORTRAITS[Math.abs(total) % CUSTOMER_PORTRAITS.length];
}

export function smsInboxTimestamp(conversation: SmsInboxConversation) {
  return conversation.lastMsgTs ?? conversation.lastMessageTs ?? 0;
}

function smsConversationName(conversation: SmsInboxConversation) {
  return (conversation.personType === "team" ? conversation.teamName?.trim() : "") || conversation.leadName?.trim() || (conversation.personType === "team" ? "Team message" : "Customer conversation");
}

export function emailThreadName(thread: Pick<EmailInboxThread, "senderName" | "senderEmail">) {
  return thread.senderName?.trim() || thread.senderEmail?.trim() || "Email conversation";
}

export function emailThreadSubject(subject: string | null | undefined) {
  return (subject ?? "").replace(/^\[From:[^\]]*\]\s*/i, "").trim() || "(no subject)";
}

function confirmationReplyFromMessage(message: ChannelMessage): ConfirmationReplyAlert | null {
  if (message.role !== "system" || !message.from.includes("Customer SMS Reply")) return null;
  let metadata: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(message.metadata ?? "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) metadata = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const intent = metadata.intent === "cancellation" ? "cancellation" : metadata.intent === "reschedule" ? "reschedule" : metadata.intent === "unclear" ? "unclear" : null;
  if (!intent) return null;
  const titleLine = message.body.split("\n").find((line) => /\*\*(?:Cancellation Request|Reschedule Request|Unclear SMS Reply)\*\*/i.test(line));
  const subject = titleLine?.match(/\*\*(?:Cancellation Request|Reschedule Request|Unclear SMS Reply)\*\*\s*—\s*(.*)$/i)?.[1]?.trim() || "Customer";
  const dateMatch = subject.match(/\s+\((\d{4}-\d{2}-\d{2})\)\s*$/);
  const customerName = (dateMatch ? subject.slice(0, dateMatch.index) : subject).trim() || "Customer";
  const replyText = message.body.split("\n").find((line) => line.trim().startsWith(">"))?.replace(/^\s*>\s*/, "").replace(/^"|"$/g, "").trim() || "No reply text recorded.";
  return { intent, customerName, serviceDate: dateMatch?.[1] ?? null, replyText, replyUrl: /^https?:\/\/\S+$/i.test(replyText) ? replyText : null,
    phone: typeof metadata.fromPhone === "string" && metadata.fromPhone.trim() ? metadata.fromPhone.trim() : null };
}

function callHandoffFromMessage(message: ChannelMessage): IncomingCallHandoff | null {
  if (message.quickAction !== "madison_call_summary") return null;
  let metadata: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(message.metadata ?? "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) metadata = parsed as Record<string, unknown>;
  } catch {
    // The persisted stream entry remains available even when legacy metadata is malformed.
  }
  const firstBodyLine = message.body.split("\n").find(Boolean)?.trim();
  const bodyIdentity = firstBodyLine?.split(" · ").map((value) => value.trim()).filter(Boolean) ?? [];
  const bodyName = bodyIdentity[0] ?? null;
  const bodyPhone = bodyIdentity[1] ?? null;
  const callerName = typeof metadata.callerName === "string" && metadata.callerName.trim()
    ? metadata.callerName.trim()
    : bodyName || "Incoming caller";
  const callerPhone = typeof metadata.callerPhone === "string" && metadata.callerPhone.trim()
    ? metadata.callerPhone.trim()
    : bodyPhone;
  const vapiCallId = typeof metadata.vapiCallId === "string" && metadata.vapiCallId.trim()
    ? metadata.vapiCallId.trim()
    : null;
  const durationSeconds = typeof metadata.durationSeconds === "number" ? metadata.durationSeconds : null;
  const outcome = typeof metadata.outcome === "string" && metadata.outcome.trim() ? metadata.outcome : "completed";
  const recordingUrl = typeof metadata.recordingUrl === "string" ? metadata.recordingUrl : mediaUrls(message.mediaUrl)[0] ?? null;
  return { vapiCallId, callerName, callerPhone, durationSeconds, outcome, recordingUrl };
}

export function leadFromCommandMessage(message: ChannelMessage): CommandLead | null {
  if (message.quickAction !== "new_lead") return null;
  let metadata: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(message.metadata ?? "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) metadata = parsed as Record<string, unknown>;
  } catch {
    // Retain the source message as a safe, generic incoming lead when legacy metadata is malformed.
  }
  const getText = (key: string) => typeof metadata[key] === "string" ? metadata[key] : "";
  const source = getText("source") || getText("utmSource");
  const sourceKey = source.trim().toLowerCase();
  const isWebOrQuoteForm = !sourceKey || ["widget", "widget-popup", "webform", "quoteform", "quote_form", "website hero section"].includes(sourceKey);
  const isIncoming = !isWebOrQuoteForm;
  const sourceLabel = sourceKey === "website hero section" ? "Website hero section" : isIncoming
    ? (source.replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()) || message.from.replace(/^[^A-Za-z0-9]+/, "") || "Incoming lead")
    : (sourceKey === "widget" || sourceKey === "widget-popup" ? "Web form" : "Quote form");
  const name = getText("leadName") || "New lead";
  const rawPrice = metadata.price === undefined || metadata.price === null || metadata.price === "" ? "" : String(metadata.price);
  const priceLabel = rawPrice ? (rawPrice.startsWith("$") ? rawPrice : `$${rawPrice}`) : null;
  const detail = [getText("serviceType"), getText("size")].filter(Boolean).join(" · ") || "New inquiry";
  const phone = getText("leadPhone").trim() || null;
  const address = getText("serviceAddress").trim() || getText("address").trim() || null;
  const claimedBy = getText("claimedBy").trim() || null;
  const serviceType = getText("serviceType").trim() || null;
  const location = getText("location").trim() || address;
  const requestedDates = getText("requestedDates").trim() || getText("requestedDate").trim() || null;
  const bedrooms = getText("bedrooms").trim() || null;
  const bathrooms = getText("bathrooms").trim() || null;
  const rooms = getText("rooms").trim() || null;
  const propertyType = getText("propertyType").trim() || null;
  const frequency = getText("frequency").trim() || null;
  const extras = Array.isArray(metadata.extras) ? metadata.extras.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
  const summary = getText("summary").trim() || getText("description").trim() || null;
  const rawSessionId = metadata.sessionId;
  const parsedSessionId = typeof rawSessionId === "number" ? rawSessionId : typeof rawSessionId === "string" && /^\d+$/.test(rawSessionId) ? Number(rawSessionId) : null;
  const sessionId = parsedSessionId !== null && Number.isSafeInteger(parsedSessionId) && parsedSessionId > 0 ? parsedSessionId : null;
  return { id: message.id, sessionId, name, sourceLabel, detail, phone, address, claimedBy, isBooked: false, bookedByAgentName: null, priceLabel, ts: message.ts, queue: isIncoming ? "incoming" : "web", serviceType, location, requestedDates, bedrooms, bathrooms, homeSize: null, rooms, propertyType, frequency, extras, summary, description: null, negotiationId: null, requestId: null, customerId: null, category: null, categoryId: null, pets: null, travelPreferences: [], nativeDetails: [], proposedTimes: [], status: null, leadPrice: null, leadPriceBreakdown: null, estimate: null, createdAt: null, requestReviewLink: null, refundRequestLink: null, attachments: [], messageId: null };
}

export function normalizedLeadPhone(value: string | null) {
  return value?.replace(/\D/g, "").slice(-10) || "";
}

function displayLeadSource(source: string | null | undefined) {
  const normalized = source?.trim().toLowerCase() ?? "";
  if (normalized === "website hero section") return "Website hero section";
  if (!normalized || ["form", "quote", "quoteform", "quote_form", "widget", "widget-popup", "webform"].includes(normalized)) return "Quote";
  if (normalized.includes("thumbtack")) return "Thumbtack";
  if (normalized === "bark") return "Bark.com";
  if (normalized === "yelp") return "Yelp";
  if (normalized === "email") return "Email";
  return normalized.replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function nativeValue(value: unknown) {
  if (value == null || value === "") return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

function leadNamesMatch(legacyName: string, nativeName: string) {
  const legacyParts = legacyName.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const nativeParts = nativeName.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  if (legacyParts.length < 2 || nativeParts.length < 2) return false;
  return legacyParts[0] === nativeParts[0]
    && (legacyParts[1] === nativeParts[1] || legacyParts[1][0] === nativeParts[1][0]);
}

export function leadForConversation(conversation: SmsInboxConversation, leads: CommandLead[]) {
  if (conversation.personType === "team") return null;
  const phone = normalizedLeadPhone(conversation.leadPhone);
  const name = conversation.leadName?.trim().toLowerCase() ?? "";
  const matched = leads.find((lead) => (
    (conversation.id > 0 && lead.sessionId === conversation.id)
    || (phone && normalizedLeadPhone(lead.phone) === phone)
    || (name && (lead.name.trim().toLowerCase() === name || leadNamesMatch(name, lead.name)))
  ));
  if (matched) return matched;
  return {
    id: conversation.id,
    sessionId: conversation.id > 0 ? conversation.id : null,
    receivedAt: conversation.receivedAt,
    name: conversation.leadName?.trim() || "Customer conversation",
    sourceLabel: displayLeadSource(conversation.leadSource),
    detail: "Conversation",
    phone: conversation.leadPhone,
    address: null,
    claimedBy: null,
    isBooked: false,
    bookedByAgentName: null,
    priceLabel: null,
    ts: smsInboxTimestamp(conversation) || Date.now(),
    queue: displayLeadSource(conversation.leadSource) === "Thumbtack" ? "incoming" as const : "web" as const,
    serviceType: null,
    location: null,
    requestedDates: null,
    bedrooms: null,
    bathrooms: null,
    homeSize: null,
    rooms: null,
    propertyType: null,
    frequency: null,
    extras: [],
    summary: null,
    description: null,
    negotiationId: null,
    requestId: null,
    customerId: null,
    category: null,
    categoryId: null,
    pets: null,
    travelPreferences: [],
    nativeDetails: [],
    proposedTimes: [],
    status: null,
    leadPrice: null,
    leadPriceBreakdown: null,
    estimate: null,
    createdAt: null,
    requestReviewLink: null,
    refundRequestLink: null,
    attachments: [],
    messageId: null,
  } satisfies CommandLead;
}

function mergeNativeThumbtackLead(lead: CommandLead, nativeLeads: NativeThumbtackLead[]) {
  if (lead.queue !== "incoming") return lead;
  const leadPhone = normalizedLeadPhone(lead.phone);
  const leadName = lead.name.trim().toLowerCase();
  const native = nativeLeads.find((candidate) => (
    (leadPhone && normalizedLeadPhone(candidate.phone) === leadPhone)
    || (leadName && (candidate.name.trim().toLowerCase() === leadName || leadNamesMatch(leadName, candidate.name)))
  ));
  if (!native) return lead;
  return {
    ...lead,
    ...native,
    id: lead.id,
    sourceLabel: "Thumbtack",
    detail: [native.serviceType, native.homeSize].filter(Boolean).join(" · ") || lead.detail,
    claimedBy: lead.claimedBy,
    priceLabel: native.leadPrice ? native.leadPrice : lead.priceLabel,
    ts: lead.ts,
    queue: lead.queue,
  };
}

export function leadHref(lead: CommandLead) {
  return lead.sessionId ? `/admin/leads?leadId=${lead.sessionId}` : `/admin/leads?search=${encodeURIComponent(lead.name)}`;
}

function nativeMatchesLead(lead: CommandLead, native: NativeThumbtackLead) {
  const phoneMatches = Boolean(normalizedLeadPhone(lead.phone) && normalizedLeadPhone(lead.phone) === normalizedLeadPhone(native.phone));
  const nameMatches = lead.name.trim().toLowerCase() === native.name.trim().toLowerCase() || leadNamesMatch(lead.name, native.name);
  return phoneMatches || nameMatches;
}

/** Leads Phase A: a lead conversation the lead list found that has no chat card (for example a lead that only texted or called). */
export function unlistedLeadToCommandLead(entry: UnlistedLeadEntry): CommandLead {
  const sourceLabel = displayLeadSource(entry.source);
  const detail = [entry.serviceType, entry.bedrooms && entry.bathrooms ? `${entry.bedrooms} Bed · ${entry.bathrooms} Bath` : null].filter(Boolean).join(" · ") || "New inquiry";
  // A Thumbtack card's dollar amount is the Thumbtack lead price; our quote is never shown in its place (owner, 2026-12-13).
  const priceLabel = entry.price && sourceLabel !== "Thumbtack" ? (entry.price.startsWith("$") ? entry.price : `$${entry.price}`) : null;
  const location = entry.address ?? entry.city ?? null;
  return { id: unlistedLeadId(entry.sessionId), unlisted: true, sessionId: entry.sessionId, receivedAt: entry.receivedAtMs, name: entry.name, sourceLabel, detail, phone: entry.phone, address: entry.address, claimedBy: entry.claimedBy ?? null, isBooked: false, bookedByAgentName: null, priceLabel, ts: entry.receivedAtMs, queue: "incoming", serviceType: entry.serviceType, location, requestedDates: null, bedrooms: entry.bedrooms, bathrooms: entry.bathrooms, homeSize: null, rooms: null, propertyType: null, frequency: null, extras: [], summary: null, description: null, negotiationId: null, requestId: null, customerId: null, category: null, categoryId: null, pets: null, travelPreferences: [], nativeDetails: [], proposedTimes: [], status: null, leadPrice: null, leadPriceBreakdown: null, estimate: null, createdAt: null, requestReviewLink: null, refundRequestLink: null, attachments: [], messageId: null };
}

export function nativeLeadToCommandLead(native: NativeThumbtackLead): CommandLead {
  const fallbackId = -Math.abs(native.negotiationId.split("").reduce((hash, char) => ((hash << 5) - hash + char.charCodeAt(0)) | 0, 0));
  return {
    ...native,
    id: native.messageId ?? fallbackId,
    sourceLabel: "Thumbtack",
    detail: [native.serviceType, native.homeSize].filter(Boolean).join(" · ") || "New inquiry",
    claimedBy: native.claimedBy,
    priceLabel: native.leadPrice,
    ts: native.createdAt ? Date.parse(native.createdAt) : Date.now(),
    queue: "incoming",
  };
}

/** "Leads right now" card (owner-approved 2026-12-24): a face on the card opens the same text drawer as a lead card. */
export function pipelineLeadToCommandLead(lead: PipelineLeadView): CommandLead {
  const sourceLabel = lead.source === "thumbtack" ? "Thumbtack" : lead.source === "website" ? "Quote" : lead.source === "phone" ? "Phone call" : lead.source === "google" ? "Google" : "Bark.com";
  const detail = [lead.serviceType, lead.bedrooms && lead.bathrooms ? `${lead.bedrooms} Bed · ${lead.bathrooms} Bath` : null].filter(Boolean).join(" · ") || "New inquiry";
  return { id: unlistedLeadId(lead.sessionId), unlisted: true, sessionId: lead.sessionId, receivedAt: lead.receivedAtMs, name: lead.name, sourceLabel, detail, phone: lead.phone, address: lead.address, claimedBy: null, isBooked: lead.stage === "booked", bookedByAgentName: null, priceLabel: null, ts: lead.receivedAtMs, queue: "incoming", serviceType: lead.serviceType, location: lead.address, requestedDates: null, bedrooms: lead.bedrooms, bathrooms: lead.bathrooms, homeSize: null, rooms: null, propertyType: null, frequency: null, extras: [], summary: null, description: null, negotiationId: null, requestId: null, customerId: null, category: null, categoryId: null, pets: null, travelPreferences: [], nativeDetails: [], proposedTimes: [], status: null, leadPrice: null, leadPriceBreakdown: null, estimate: null, createdAt: null, requestReviewLink: null, refundRequestLink: null, attachments: [], messageId: null };
}

function isHiddenCommandNotification(message: ChannelMessage) {
  if (message.quickAction === CLAUDE_CUSTOMER_TASK_ACTION) return false;
  if (HIDDEN_COMMAND_QUICK_ACTIONS.includes(message.quickAction as (typeof HIDDEN_COMMAND_QUICK_ACTIONS)[number])) return true;
  if (message.quickAction === "sync_watchdog") return true;
  if (message.role === "system" && /\bSync Alert\b/i.test(message.body)) return true;
  return message.quickAction === "unanswered_alarm" && /new .*lead/i.test(message.body);
}

function isServiceAlert(message: ChannelMessage) {
  if (message.quickAction === CLAUDE_CUSTOMER_TASK_ACTION) return false;
  if (message.role !== "system") return false;
  return message.quickAction === "post_start_overdue"
    || message.quickAction === "possible_noshow"
    || /\bno\s*-?\s*check-?in\b/i.test(message.body);
}

/** Scrolls only the message list so the element shows centred (or at the top), never the page around it
 *  (owner, 2026-12-17: the mention bell scrolled the whole page and cut off the top of the header). */
function scrollWithinList(list: HTMLElement | null, element: HTMLElement | null, block: "center" | "start") {
  if (!list || !element || !list.contains(element)) return;
  const offset = element.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
  const top = block === "center" ? offset - (list.clientHeight - element.offsetHeight) / 2 : offset;
  list.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
}

function Avatar({ name, photoUrl, className = "" }: { name: string; photoUrl?: string | null; className?: string }) {
  return photoUrl ? <img className={className} src={photoUrl} alt={`${name} profile`} /> : <span className={className}>{initials(name)}</span>;
}

type AgentPerformanceSnapshot = {
  range: "week" | "month";
  dateFrom: string;
  dateTo: string;
  leadsAssigned: number;
  bookedCount: number;
  bookedRevenue: number;
  conversionRate: number;
};

function performanceDateLabel(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, 12)).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function leadCardConversation(lead: CommandLead, smsInbox: SmsInboxConversation[]) {
  const phone = normalizedLeadPhone(lead.phone);
  const name = lead.name.trim().toLowerCase();
  return smsInbox.find((conversation) => (
    (lead.sessionId !== null && conversation.id === lead.sessionId)
    || (phone && normalizedLeadPhone(conversation.leadPhone) === phone)
    || (name && conversation.leadName?.trim().toLowerCase() === name)
  )) ?? null;
}

export function leadCardStatus(lead: CommandLead, smsInbox: SmsInboxConversation[]) {
  if (lead.isBooked) return { kind: "booked", label: "Booked", ts: lead.ts } as const;
  const conversation = leadCardConversation(lead, smsInbox);
  if (!conversation) return { kind: "new", label: "New", ts: lead.ts } as const;
  const replied = conversation.lastSenderRole === "user" || conversation.hasUnanswered;
  const ts = conversation.lastMessageTs ?? conversation.lastMsgTs ?? lead.ts;
  return replied
    ? { kind: "replied", label: "Replied", ts } as const
    : conversation.lastSenderRole === "assistant"
      ? { kind: "texted", label: "Texted", ts } as const
      : { kind: "new", label: "New", ts } as const;
}

function LeadQueue({ title, description, leads, smsInbox, board = null, onFollowUpSaved, onNotice, notesEnabled = false, claimPending, bookingPending, callPending, bridgePending, onClaim, onUnclaim, onMarkBooked, onUnbook, onCall, onTestBridge, onOpenSms }: { title: string; description: string; leads: CommandLead[]; smsInbox: SmsInboxConversation[]; notesEnabled?: boolean; claimPending: boolean; bookingPending: boolean; callPending: boolean; bridgePending: boolean; onClaim: (lead: CommandLead) => void; onUnclaim: (lead: CommandLead) => void; onMarkBooked: (lead: CommandLead) => void; onUnbook: (lead: CommandLead) => void; onCall: (lead: CommandLead) => void; onTestBridge: (lead: CommandLead) => void; onOpenSms: (lead: CommandLead) => void; board?: Map<string, LeadBoardEntry> | null; onFollowUpSaved?: () => void; onNotice?: (message: string) => void }) {

  const orderedLeads = newestFirst(withoutLostLeads(leads, board)); // All leads: newest first, always; lost leads leave the list (owner, 2026-12-13)
  const followUps = board ? followUpStream(orderedLeads, board) : null;
  const callNotesUtils = trpc.useUtils();
  const callNotesAvailabilityInput = useMemo(() => ({ leads: leads.map(lead => ({ key: String(lead.id), sessionId: lead.sessionId, phone: lead.phone })) }), [leads]);
  const callNotesAvailability = trpc.voice.getLeadCallNotesAvailability.useQuery(callNotesAvailabilityInput, {
    enabled: notesEnabled && leads.length > 0, staleTime: 30_000, refetchOnWindowFocus: false, retry: false,
  });
  const callNotesAvailableById = new Map((callNotesAvailability.isError ? [] : callNotesAvailability.data?.leads ?? []).map(item => [item.key, item.hasCalls]));
  const [selectedLead, setSelectedLead] = useState<CommandLead | null>(null);
  const [callNotesLead, setCallNotesLead] = useState<CommandLead | null>(null);
  const callNotesTrigger = useRef<HTMLButtonElement | null>(null);
  const [leadView, setLeadView] = useState<"all" | "followups">("all");
  const [lostUndo, setLostUndo] = useState<LeadLostUndo | null>(null);
  // Tab alerts (owner-approved 2026-12-15): "All leads" blinks while a new lead has not been called or texted by staff,
  // "Follow-ups" while a lead that moved into "Needs you now" has not been (see updateLeadTabAlerts). The list never
  // switches tabs by itself. A browser's first look starts with no blinks (for its first minute, while the lists load).
  const alertMemory = useRef<{ memory: LeadTabAlertMemory | null; warmUntil: number } | null>(null);
  const [newLeadAlertCount, setNewLeadAlertCount] = useState(0);
  const [followUpAlertCount, setFollowUpAlertCount] = useState(0);
  useEffect(() => {
    if (!board || !followUps) return;
    const storage = (() => { try { return window.localStorage; } catch { return null; } })();
    if (!alertMemory.current) {
      const stored = readLeadTabAlertMemory(storage);
      alertMemory.current = { memory: stored, warmUntil: stored ? 0 : Date.now() + 60_000 };
    }
    const nowMs = Date.now();
    const result = updateLeadTabAlerts(nowMs < alertMemory.current.warmUntil ? null : alertMemory.current.memory, {
      leads: orderedLeads.map((lead) => ({ key: String(lead.id), receivedAtMs: lead.receivedAt ?? lead.ts, entry: board.get(String(lead.id)) ?? null })),
      needingYou: followUps.now.flatMap((lead) => { const entry = board.get(String(lead.id)); return entry ? [{ key: String(lead.id), entry }] : []; }),
    }, nowMs);
    alertMemory.current.memory = result.memory;
    writeLeadTabAlertMemory(storage, result.memory);
    setNewLeadAlertCount(result.newLeadAlerts.length);
    setFollowUpAlertCount(result.followUpAlerts.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, leads]);
  useEffect(() => {
    setSelectedLead((current) => current ? leads.find((lead) => lead.id === current.id) ?? current : current);
  }, [leads]);
  const copyPhone = (phone: string) => { void navigator.clipboard?.writeText(phone); };
  const renderLeadCard = (lead: CommandLead) => { const status = leadCardStatus(lead, smsInbox); const conversation = leadCardConversation(lead, smsInbox); const tone = status.kind === "booked" ? null : leadCardTone(board?.get(String(lead.id))); return <section className={`ccc-live-lead-primary${lead.claimedBy ? "" : " is-unclaimed"}${status.kind === "booked" ? " is-booked" : ""}${tone ? ` has-tone is-tone-${tone.tone}${tone.pulse ? " is-pulse" : ""}` : ""}`} key={lead.id} role="button" tabIndex={0} onClick={() => setSelectedLead(lead)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelectedLead(lead); } }}>
    {tone && <span className={`ccc-lead-tone-badge is-tone-${tone.tone}`}>{tone.badge}</span>}
    <div className="ccc-live-lead-primary-identity"><img src={customerPortraitFor(lead.name)} alt={`Client portrait illustration for ${lead.name}`} /><span><strong>{lead.name}{lead.unlisted && <i className="ccc-lead-found-tag" title={FOUND_LEAD_HINT}>{FOUND_LEAD_LABEL}</i>}</strong><small>{lead.queue === "web" ? `Quote requested · ${lead.sourceLabel}` : `${lead.sourceLabel} · ${lead.detail}`}</small><em className={`is-${status.kind}`}><i /> <span>{status.label}</span><time>{formatRelative(status.ts)}</time></em></span>{lead.priceLabel && <b>{lead.priceLabel}</b>}</div>
    <div className="ccc-live-lead-activity"><span>Received {formatRelative(lead.receivedAt ?? lead.ts)}</span>{conversation?.calledAt && <span>Called {formatRelative(conversation.calledAt)}</span>}</div>
    {board?.get(String(lead.id)) && <LeadFollowUpStrip entry={board.get(String(lead.id))!} lead={lead} onSaved={() => onFollowUpSaved?.()} onNotice={(message) => onNotice?.(message)} onLost={setLostUndo} />}
    {lead.phone && <div className="ccc-live-lead-primary-contact"><span><Phone />{formatPhoneDisplay(lead.phone)}</span><div><button type="button" aria-label={`Open text conversation with ${lead.name}`} title="Open text conversation" onClick={(event) => { event.stopPropagation(); onOpenSms(lead); }}><MessageSquare /></button><button type="button" aria-label={`Call ${lead.name} through office`} title="Call through office" disabled={callPending} onClick={(event) => { event.stopPropagation(); onCall(lead); }}><Phone /></button></div></div>}
    {lead.location && <p className="ccc-live-lead-primary-detail"><MapPin />{lead.location}</p>}
    <p className="ccc-live-lead-primary-detail"><Sparkles />{lead.serviceType || lead.detail}</p>
    <div className="ccc-live-lead-chip-row">{[lead.requestedDates, lead.bedrooms && lead.bathrooms ? `${lead.bedrooms} Bed · ${lead.bathrooms} Bath` : lead.rooms, lead.frequency].filter(Boolean).map((value) => <span key={value}>{value}</span>)}</div>
    <footer><button type="button" className={lead.claimedBy ? "is-claimed ccc-live-lead-claim-pill" : "ccc-live-lead-claim-pill"} title={lead.claimedBy ? `Unclaim lead from ${lead.claimedBy}` : "Claim lead"} aria-label={lead.claimedBy ? `Unclaim lead from ${lead.claimedBy}` : "Claim lead"} disabled={claimPending} onClick={(event) => { event.stopPropagation(); lead.claimedBy ? onUnclaim(lead) : onClaim(lead); }}>{lead.claimedBy ? <><Check />{firstName(lead.claimedBy)}</> : <><Users />Claim</>}</button><button type="button" className={lead.isBooked ? "is-booked" : ""} disabled={bookingPending || !lead.sessionId} onClick={(event) => { event.stopPropagation(); lead.isBooked ? onUnbook(lead) : onMarkBooked(lead); }}>{lead.isBooked ? <><Check />Booked</> : "Book"}</button><LeadCallNotesButton name={lead.name} hasCalls={callNotesAvailableById.get(String(lead.id)) ?? null} onOpen={button => { callNotesTrigger.current = button; setCallNotesLead(lead); }} /><button type="button" className="ccc-live-lead-view-button ccc-live-lead-view-icon" aria-label={`View details for ${lead.name}`} title="View lead details" onClick={(event) => { event.stopPropagation(); setSelectedLead(lead); }}><Eye /></button></footer>
  </section>; };
  return (
    <article className={`ccc-context-card ccc-live-lead-queue ${orderedLeads.length ? "has-leads" : ""}`}>
      <header><span><Users />{title}</span><b>{leads.length}</b></header>
      <p className="ccc-live-lead-queue-description">{description}</p>
      {lostUndo && <LeadLostUndoBar key={lostUndo.sessionId} undo={lostUndo} onClose={() => setLostUndo(null)} onSaved={() => onFollowUpSaved?.()} onNotice={(message) => onNotice?.(message)} />}
      {followUps && <div className="ccc-lead-view-switch"><div className="ccc-lead-view-tabs" role="group" aria-label="Lead views"><button type="button" className={newLeadAlertCount ? "is-flashing" : undefined} aria-pressed={leadView === "all"} aria-label={`All leads: ${orderedLeads.length}${newLeadAlertCount ? `, ${newLeadAlertCount} new not called or texted yet` : ""}`} onClick={() => setLeadView("all")}>All leads <b>{orderedLeads.length}</b></button><button type="button" className={followUpAlertCount ? "is-flashing" : undefined} aria-pressed={leadView === "followups"} aria-label={`Follow-ups: ${followUps.now.length} need you now, ${followUps.upcoming.length} coming up`} onClick={() => setLeadView("followups")}>Follow-ups <b className={followUps.now.length ? "is-due" : undefined}>{followUps.now.length}</b></button></div>{followUps.upcoming.length > 0 && <p className="ccc-lead-view-note">+{followUps.upcoming.length} follow-up{followUps.upcoming.length === 1 ? "" : "s"} coming up later</p>}</div>}
      {followUps && leadView === "followups" ? <div className="ccc-live-lead-list">
        <section className="ccc-lead-group is-act_now" aria-label="Needs you now"><h4 className="ccc-lead-group-header">Needs you now <b>{followUps.now.length}</b></h4>{followUps.now.length ? followUps.now.map(renderLeadCard) : <p className="ccc-lead-group-empty">No replies, missed calls, follow-ups or calls due right now.</p>}</section>
        {followUps.upcoming.length > 0 && <section className="ccc-lead-group is-follow_up" aria-label="Coming up"><h4 className="ccc-lead-group-header">Coming up <b>{followUps.upcoming.length}</b></h4>{followUps.upcoming.map(renderLeadCard)}</section>}
      </div> : orderedLeads.length ? <div className="ccc-live-lead-list">{orderedLeads.map(renderLeadCard)}</div> : <p className="ccc-live-card-empty">No leads in this queue.</p>}
      {selectedLead && <LeadDetailPanel lead={selectedLead} followUp={board?.get(String(selectedLead.id)) ?? null} onClose={() => setSelectedLead(null)} onClaim={onClaim} onUnclaim={onUnclaim} claimPending={claimPending} bookingPending={bookingPending} onMarkBooked={onMarkBooked} onUnbook={onUnbook} onOpenSms={onOpenSms} onTestBridge={onTestBridge} bridgePending={bridgePending} onCopyPhone={copyPhone} />}
      {callNotesLead && <LeadCallNotesDialog lead={callNotesLead} onClose={() => { setCallNotesLead(null); void callNotesUtils.voice.getLeadCallNotesAvailability.invalidate(callNotesAvailabilityInput); }} returnFocus={() => callNotesTrigger.current?.focus()} />}
    </article>
  );
}

function LeadDetailPanel({ lead, followUp = null, onClose, onClaim, onUnclaim, claimPending, bookingPending, onMarkBooked, onUnbook, onOpenSms, onTestBridge, bridgePending, onCopyPhone }: { lead: CommandLead; onClose: () => void; onClaim: (lead: CommandLead) => void; onUnclaim: (lead: CommandLead) => void; claimPending: boolean; bookingPending: boolean; onMarkBooked: (lead: CommandLead) => void; onUnbook: (lead: CommandLead) => void; onOpenSms: (lead: CommandLead) => void; onTestBridge: (lead: CommandLead) => void; bridgePending: boolean; onCopyPhone: (phone: string) => void; followUp?: LeadBoardEntry | null }) {
  return <div className="ccc-lead-detail-backdrop" role="presentation" onMouseDown={onClose}>
    <aside className="ccc-lead-detail-panel" role="dialog" aria-modal="true" aria-label={`${lead.name} lead details`} onMouseDown={(event) => event.stopPropagation()}>
      <header><div><small>LEAD DETAILS</small><h2>{lead.name}</h2><p>{lead.sourceLabel} · {formatRelative(lead.ts)}</p></div><button type="button" aria-label="Close lead details" onClick={onClose}><X /></button></header>
      <div className="ccc-lead-detail-scroll">
        <div className="ccc-lead-detail-hero"><img src={customerPortraitFor(lead.name)} alt={`Client portrait illustration for ${lead.name}`} /><div><strong>{lead.serviceType || lead.detail}</strong><span><i />New inquiry</span></div></div>
        {lead.phone && <div className="ccc-lead-detail-phone"><div><Phone /><strong>{formatPhoneDisplay(lead.phone)}</strong><small>Customer phone · Provided by {lead.sourceLabel}</small></div><span><button type="button" aria-label="Copy phone" onClick={() => onCopyPhone(lead.phone!)}><Copy /></button><button type="button" aria-label={`Call ${lead.name} through office`} onClick={() => onTestBridge(lead)} disabled={bridgePending}><Phone /></button></span></div>}
        <div className="ccc-live-lead-chip-row">{[lead.serviceType, lead.requestedDates, lead.homeSize || (lead.bedrooms && lead.bathrooms ? `${lead.bedrooms} Bed · ${lead.bathrooms} Bath` : lead.rooms), lead.propertyType, lead.frequency, lead.status, lead.leadPrice, lead.negotiationId && `Negotiation ${lead.negotiationId}`, ...lead.extras].filter(Boolean).map((value) => <span key={value}>{value}</span>)}</div>
        <section className="ccc-lead-detail-section"><h3><ClipboardList />Lead info</h3><dl>
          {lead.negotiationId && <><dt>Negotiation ID</dt><dd>{lead.negotiationId}</dd></>}
          {lead.requestId && <><dt>Request ID</dt><dd>{lead.requestId}</dd></>}
          {lead.customerId && <><dt>Customer ID</dt><dd>{lead.customerId}</dd></>}
          {lead.category && <><dt>Category</dt><dd>{lead.category}{lead.categoryId ? ` (${lead.categoryId})` : ""}</dd></>}
          {lead.status && <><dt>Status</dt><dd>{lead.status}</dd></>}
          {lead.leadPrice && <><dt>Thumbtack lead price</dt><dd>{lead.leadPrice}{nativeValue(lead.leadPriceBreakdown) ? ` · ${nativeValue(lead.leadPriceBreakdown)}` : ""}</dd></>}
          {lead.location && <><dt><MapPin />Location</dt><dd>{lead.location}</dd></>}
          {lead.address && lead.address !== lead.location && <><dt><Home />Address</dt><dd>{lead.address}</dd></>}
          {lead.requestedDates && <><dt><CalendarDays />Requested cleaning dates</dt><dd>{lead.requestedDates}</dd></>}
          {lead.travelPreferences.length > 0 && <><dt>Travel preferences</dt><dd>{lead.travelPreferences.join(", ")}</dd></>}
          {lead.pets && <><dt>Pets</dt><dd>{lead.pets}</dd></>}
          {lead.createdAt && <><dt>Thumbtack created at</dt><dd>{new Date(lead.createdAt).toLocaleString()}</dd></>}
        </dl></section>
        {followUp && <LeadCallHistory entry={followUp} />}
        {lead.summary && <section className="ccc-lead-detail-section"><h3><Sparkles />Customer request summary</h3><p className="ccc-lead-detail-summary">{lead.summary}</p></section>}
        {lead.description && lead.description !== lead.summary && <section className="ccc-lead-detail-section"><h3>Original customer request</h3><p className="ccc-lead-detail-summary">{lead.description}</p></section>}
        {lead.proposedTimes.length > 0 && <section className="ccc-lead-detail-section"><h3><CalendarDays />Proposed time windows</h3><ul className="ccc-lead-detail-list">{lead.proposedTimes.map((time, index) => <li key={`${time.start}-${time.end}-${index}`}>{time.start ? new Date(time.start).toLocaleString() : ""}{time.end ? ` – ${new Date(time.end).toLocaleString()}` : ""}</li>)}</ul></section>}
        {lead.nativeDetails.length > 0 && <section className="ccc-lead-detail-section"><h3>All Thumbtack request fields</h3><dl>{lead.nativeDetails.map((detail, index) => <Fragment key={`${detail.question}-${index}`}><dt>{detail.question || "Request detail"}</dt><dd>{detail.answer || "—"}</dd></Fragment>)}</dl></section>}
        {(lead.estimate || lead.attachments.length > 0 || lead.requestReviewLink || lead.refundRequestLink) && <section className="ccc-lead-detail-section"><h3>Native payload references</h3><dl>{lead.estimate && <><dt>Estimate</dt><dd>{nativeValue(lead.estimate)}</dd></>}{lead.attachments.length > 0 && <><dt>Attachments</dt><dd>{nativeValue(lead.attachments)}</dd></>}{lead.requestReviewLink && <><dt>Review link</dt><dd><a href={lead.requestReviewLink} target="_blank" rel="noreferrer">Open Thumbtack review</a></dd></>}{lead.refundRequestLink && <><dt>Refund link</dt><dd><a href={lead.refundRequestLink} target="_blank" rel="noreferrer">Open refund request</a></dd></>}</dl></section>}
      </div>
      <footer><button type="button" className={lead.claimedBy ? "is-claimed" : ""} disabled={claimPending} onClick={() => lead.claimedBy ? onUnclaim(lead) : onClaim(lead)}>{lead.claimedBy ? <><Check />{lead.claimedBy}</> : <><Users />Claim</>}</button><button type="button" className={lead.isBooked ? "is-booked" : ""} disabled={bookingPending || !lead.sessionId} onClick={() => lead.isBooked ? onUnbook(lead) : onMarkBooked(lead)}>{lead.isBooked ? <><Check />Booked</> : "Book"}</button>{lead.phone && <button type="button" onClick={() => onOpenSms(lead)}><MessageSquare />Text</button>}{lead.phone && <button type="button" className="ccc-live-test-bridge-button" disabled={bridgePending} onClick={() => onTestBridge(lead)}><PhoneCall />{bridgePending ? "Starting…" : "Test office bridge"}</button>}<a href={leadHref(lead)}>Open CRM <ChevronRight /></a></footer>
    </aside>
  </div>;
}

function ServiceAlertPanel({ alerts }: { alerts: ChannelMessage[] }) {
  const [open, setOpen] = useState(false);
  if (!alerts.length) return null;
  return <div className="ccc-live-service-alert-control">
    <button type="button" className={open ? "is-open" : ""} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((value) => !value)}><Activity />Alerts <b>{alerts.length}</b></button>
    {open && <div className="ccc-live-service-alert-popover" role="dialog" aria-label="Service alerts">
      <header><span><Activity />Service alerts</span><button type="button" aria-label="Close service alerts" onClick={() => setOpen(false)}><X /></button></header>
      <p>Latest field check-in notices</p>
      <div className="ccc-live-service-alert-scroll" aria-label="Service alert history">
        {alerts.map((alert) => <div className="ccc-live-service-alert" key={alert.id}>
          <div><span className={alert.quickAction === "possible_noshow" ? "is-critical" : ""}>{alert.quickAction === "possible_noshow" ? "Possible no-show" : "Overdue check-in"}</span><time>{formatTime(alert.ts)}</time></div>
          <p>{alert.body}</p>
        </div>)}
      </div>
    </div>}
  </div>;
}

function LoginGate({ onSuccess }: { onSuccess: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!email.trim() || !password) return;
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/agents/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        setError(result.error || "Login failed. Please try again.");
        return;
      }
      onSuccess();
    } catch {
      setError("Login failed. Please try again.");
    } finally {
      setPending(false);
    }
  };

  return (
    <main className="ccc-app ccc-live-login">
      <form className="ccc-static-modal" onSubmit={submit}>
        <header><div><MessageSquare /><span><strong>MIB Command</strong><small>Sign in to access the command channel</small></span></div></header>
        <label>Email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required /></label>
        <label>Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required /></label>
        {error && <p className="ccc-live-login-error">{error}</p>}
        <footer><button type="submit" disabled={pending || !email || !password}>{pending ? <Loader2 className="animate-spin" /> : <Send />}Sign in</button></footer>
      </form>
    </main>
  );
}

export default function CommandChatExactLive({ layout = "full", board }: { layout?: "full" | "board"; board?: string } = {}) {
  // Board routing (owner-approved 2026-12-18): on Baseboard each board shows only its own conversations (Command Chat:
  // management, exceptions and escalations). `board` is used only with layout="board"; the production page shows everything.
  const boardKey = layout === "board" ? (board ?? COMMAND_BOARD_KEY) : null;
  const roomChannel = boardKey && boardKey !== COMMAND_BOARD_KEY ? boardKey : null;
  // AI teammates you can tag: Maya on Command Chat; on each board the three shown at its top (owner, 2026-12-19: "the
  // ability to @ the agents that are showing on that board"). Their replies show their pictures.
  const commandAiTeam: readonly AiTeammate[] = roomChannel ? boardTeam(roomChannel) : boardKey === COMMAND_BOARD_KEY ? COMMAND_AI_TEAM : NO_AI_TEAM;
  const utils = trpc.useUtils();
  const { data: agentMe, isLoading: agentLoading, isError: agentError, isSuccess: agentChecked, refetch: refetchAgent } = trpc.agents.me.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
    retry: 2,
    retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 4000),
    refetchOnWindowFocus: true,
  });
  const isAuthenticated = Boolean(agentMe);
  const callerName = agentMe?.name || "MIB Team";
  const channel: ChannelKey = "command";
  const LEAD_ALERT_URL = "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/bMcVRxTSaTukZing.wav";
  const [smsSearch, setSmsSearch] = useState("");
  const [leftRailTab, setLeftRailTab] = useState<"sms" | "email" | "direct">("sms");
  // Command Chat, Slack-style basics (owner-approved 2026-12-12): private messages, search, thread focus.
  const [dmOpenKey, setDmOpenKey] = useState<string | null>(null);
  const [dmFocusId, setDmFocusId] = useState<number | null>(null);
  const [threadFocusId, setThreadFocusId] = useState<number | null>(null);
  const [teamSearchOpen, setTeamSearchOpen] = useState(false);
  // Command bar (owner-approved 2026-12-22): the top bar search's "Search board messages" row opens this search with its words.
  const [teamSearchWords, setTeamSearchWords] = useState("");
  const [issueEngineOpen, setIssueEngineOpen] = useState(false);
  const [issueEngineInitialId, setIssueEngineInitialId] = useState<number | null>(null);
  const [unreadMentionIds, setUnreadMentionIds] = useState<number[]>([]);
  const [modal, setModal] = useState<ModalKind>(null);
  const [threadId, setThreadId] = useState<number | null>(() => {
    // Board threads (owner-approved 2026-12-23): the open thread is kept in the address (?thread=123), so a link opens it.
    if (layout !== "board" || typeof window === "undefined") return null;
    const fromUrl = Number(new URLSearchParams(window.location.search).get("thread"));
    return Number.isInteger(fromUrl) && fromUrl > 0 ? fromUrl : null;
  });
  useEffect(() => {
    if (layout !== "board" || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const current = url.searchParams.get("thread");
    const next = threadId !== null ? String(threadId) : null;
    if (current === next) return;
    if (next) url.searchParams.set("thread", next); else url.searchParams.delete("thread");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [layout, threadId]);
  const [rightPanelTab, setRightPanelTab] = useState<"leads" | "tasks">("leads");
  const [allThreadsOpen, setAllThreadsOpen] = useState(false);
  const [threadDraft, setThreadDraft] = useState("");
  const [replyTarget, setReplyTarget] = useState<QuoteReplyTarget | null>(null);
  const [notice, setNotice] = useState("");
  const [issueTitle, setIssueTitle] = useState("");
  const [issueNotes, setIssueNotes] = useState("");
  const [issueType, setIssueType] = useState<(typeof ISSUE_TYPES)[number][0]>("internal_task");
  const [reminderBody, setReminderBody] = useState("");
  const [reminderMinutes, setReminderMinutes] = useState(15);
  const [pinBody, setPinBody] = useState("");
  const [bookingPerson, setBookingPerson] = useState("");
  const [bookingAmount, setBookingAmount] = useState("");
  const [selectedSmsConversation, setSelectedSmsConversation] = useState<SmsInboxConversation | null>(null);
  const [showNewMessage, setShowNewMessage] = useState(false);
  const [selectedLeadDetail, setSelectedLeadDetail] = useState<CommandLead | null>(null);
  const [selectedLeadCardPhone, setSelectedLeadCardPhone] = useState<string | null>(null);
  const [selectedLeadCardDraft, setSelectedLeadCardDraft] = useState<{ scenario: string; jobContext: string } | null>(null);
  const [selectedLeadCardSnapshot, setSelectedLeadCardSnapshot] = useState<CommandLead | null>(null);
  const [optimisticClaimedBy, setOptimisticClaimedBy] = useState<Record<number, string | null>>({});
  const [optimisticBookedBySession, setOptimisticBookedBySession] = useState<Record<number, string>>({});
  const [optimisticUnbookedSessions, setOptimisticUnbookedSessions] = useState<Record<number, boolean>>({});
  const [leadBookingDraft, setLeadBookingDraft] = useState<{ lead: CommandLead; amount: string; error: string } | null>(null);
  const [selectedEmailThreadId, setSelectedEmailThreadId] = useState<string | null>(null);
  const closeEmailThread = useCallback(() => setSelectedEmailThreadId(null), []);
  // Photo viewer (board threads, owner-approved 2026-12-23): left/right arrows step through the message's other photos.
  const [lightbox, setLightbox] = useState<{ urls: string[]; index: number } | null>(null);
  const setLightboxUrl = useCallback((url: string | null, group?: string[]) => {
    if (!url) { setLightbox(null); return; }
    const urls = group && group.includes(url) ? group : [url];
    setLightbox({ urls, index: urls.indexOf(url) });
  }, []);
  const [pendingOutgoingMessages, setPendingOutgoingMessages] = useState<ChannelMessage[]>([]);
  const [todayDateStr, setTodayDateStr] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }));
  const [madisonOpen, setMadisonOpen] = useState(false);
  const [incomingCommandMessage, setIncomingCommandMessage] = useState<{ from: string } | null>(null);
  /** Boards (owner, 2026-12-18): new items that came in below while you were scrolled up (stays until seen). */
  const [boardNewBelow, setBoardNewBelow] = useState(0);
  const conversationDrawerOpen = Boolean(selectedSmsConversation || selectedEmailThreadId);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const messageStreamRef = useRef<HTMLDivElement>(null);
  const centerFeedInitialScrollDone = useRef(false);
  const centerFeedNearBottomRef = useRef(true);
  const scrollAfterSendRef = useRef(false);
  const lastSeenCommandMsgIdRef = useRef<number | undefined>(undefined);
  const incomingCommandMessageTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (selectedSmsConversation) {
      setMadisonOpen(false);
      setSelectedEmailThreadId(null);
    }
  }, [selectedSmsConversation]);

  useEffect(() => {
    setSelectedLeadDetail(null);
  }, [selectedSmsConversation?.id]);

  useEffect(() => {
    if (selectedEmailThreadId) {
      setMadisonOpen(false);
      setSelectedSmsConversation(null);
      setSelectedLeadCardPhone(null);
      setSelectedLeadCardDraft(null);
      setSelectedLeadCardSnapshot(null);
    }
  }, [selectedEmailThreadId]);

  // Load speed: the channel feed's FIRST fetch starts only once the live stream is connected (the server
  // registers the listener before it says "connected"), so nothing created between the fetch and the stream
  // can be missed and no catch-up reload is needed. If the stream is not up within 1.5 s the feed loads anyway
  // and the existing reload on connect still runs. Later reconnects reload exactly as before.
  const [feedStreamGate, setFeedStreamGate] = useState<"waiting" | "connected" | "timeout">("waiting");
  useEffect(() => {
    if (!isAuthenticated || feedStreamGate !== "waiting") return;
    const timer = setTimeout(() => setFeedStreamGate((gate) => gate === "waiting" ? "timeout" : gate), 1_500);
    return () => clearTimeout(timer);
  }, [isAuthenticated, feedStreamGate]);
  // Essentials are sent on their own (never waiting for slower queries); secondary information is batched
  // separately and starts once the channel feed has loaded. Polling and real-time updates are unchanged.
  const ownRequest = { trpc: { context: { batch: "none" } } } as const;
  const background = { trpc: { context: { batch: "background" } } } as const;
  // Live board updates (owner-approved 2027-01-02, @/lib/liveBoardUpdates): with the switch on, live signals bring only what
  // changed, so the full check runs every 2 minutes instead of 30 seconds (8 for a team chat) and not on every tab switch;
  // coming back after 5+ minutes away catches up at once. Switch off: exactly as before.
  const liveBoard = useLiveBoardUpdates(isAuthenticated);
  const feedQuery = trpc.opsChat.listChannelMessages.useQuery(
    { channel },
    { enabled: isAuthenticated && feedStreamGate !== "waiting", refetchInterval: liveBoard ? LIVE_BOARD_SAFETY_CHECK_MS : 30_000, refetchIntervalInBackground: false, ...(liveBoard ? { refetchOnWindowFocus: false } : {}), ...ownRequest },
  );  // Saved board feed (owner, 2026-12-18, "Build speed plan"; same approach as Slack and WhatsApp Web): boards show the copy
  // this browser saved last time at once, even after a reload, until the fresh feed arrives and replaces it. Boards
  // only: the old Command Chat page never sees the saved copy. Sounds, pop-ups, the "New messages" line and the
  // "new below" count wait for the fresh feed, so nothing already seen alerts again.
  const savedFeedUser = layout === "board" && agentMe ? String(agentMe.id) : null;
  const [savedFeed, setSavedFeed] = useState<ChannelMessage[] | null>(null);
  useEffect(() => {
    if (!savedFeedUser) return;
    let current = true;
    void savedBoardFeed(savedFeedUser, channel).then((messages) => { if (current && messages) setSavedFeed(messages as ChannelMessage[]); });
    return () => { current = false; };
  }, [channel, savedFeedUser]);
  const feedIsSavedCopy = layout === "board" && !feedQuery.data && Boolean(savedFeed);
  const channelMessages = feedQuery.data ?? (feedIsSavedCopy ? savedFeed! : []);
  const feedFetching = feedQuery.isLoading && !feedIsSavedCopy;
  const feedInMemory = feedQuery.isSuccess || feedIsSavedCopy;
  useEffect(() => {
    if (!savedFeedUser || !feedQuery.data) return;
    const fresh = feedQuery.data;
    const timer = setTimeout(() => { void saveBoardFeed(savedFeedUser, channel, fresh); }, 1_000);
    return () => clearTimeout(timer);
  }, [channel, feedQuery.data, savedFeedUser]);
  // Signed out (the sign-in check answered "nobody"): remove the saved copy from this browser.
  useEffect(() => { if (agentChecked && !agentMe) void forgetBoardFeeds(); }, [agentChecked, agentMe]);
  useEffect(() => { if (agentChecked && !agentMe) forgetFeedVersions(); }, [agentChecked, agentMe]);

  // A department board's own team chat (its channel), shown with the cards routed to it.
  const roomMessagesQuery = trpc.opsChat.listChannelMessages.useQuery(
    { channel: roomChannel ?? "command" },
    { enabled: isAuthenticated && Boolean(roomChannel), refetchInterval: liveBoard ? LIVE_BOARD_SAFETY_CHECK_MS : 8_000, refetchIntervalInBackground: false, ...(liveBoard ? { refetchOnWindowFocus: false } : {}), ...ownRequest },
  );
  // Smooth boards (owner-approved 2026-12-20): each board's team chat is saved in this browser like the cards above, and
  // shown at once until the fresh one arrives. Cleared with the cards on sign-out (boardFeedStore.ts).
  const [savedRoomFeed, setSavedRoomFeed] = useState<ChannelMessage[] | null>(null);
  useEffect(() => {
    if (!savedFeedUser || !roomChannel) return;
    let current = true;
    void savedBoardFeed(savedFeedUser, roomChannel).then((messages) => { if (current && messages) setSavedRoomFeed(messages as ChannelMessage[]); });
    return () => { current = false; };
  }, [roomChannel, savedFeedUser]);
  const roomIsSavedCopy = Boolean(roomChannel) && !roomMessagesQuery.data && Boolean(savedRoomFeed);
  const roomMessages = roomChannel ? (roomMessagesQuery.data ?? (roomIsSavedCopy ? savedRoomFeed! : [])) as ChannelMessage[] : EMPTY_CHANNEL_MESSAGES;
  useEffect(() => {
    if (!savedFeedUser || !roomChannel || !roomMessagesQuery.data) return;
    const fresh = roomMessagesQuery.data;
    const timer = setTimeout(() => { void saveBoardFeed(savedFeedUser, roomChannel, fresh); }, 1_000);
    return () => clearTimeout(timer);
  }, [roomChannel, roomMessagesQuery.data, savedFeedUser]);
  /** The board's own team chat is in from the server (not only the saved copy). */
  const roomChatFresh = !roomChannel || (!roomIsSavedCopy && (roomMessagesQuery.isSuccess || roomMessagesQuery.isError));
  // Waiting for the stream counts as loading, so the feed shows its spinner rather than an empty channel.
  // Load speed, boards only (owner, 2026-12-18): cards already loaded in this tab show at once; only a first load waits for the stream
  // (the reload when the stream connects still catches anything new).
  // Smooth boards (owner-approved 2026-12-20): the cards never wait for the board's team chat; its lines slot in when they arrive.
  const messagesLoading = feedFetching || (isAuthenticated && feedStreamGate === "waiting" && !(layout === "board" && feedInMemory)) || (Boolean(roomChannel) && roomMessagesQuery.isLoading && !roomIsSavedCopy && !feedInMemory);
  const backgroundReady = isAuthenticated && !messagesLoading && feedStreamGate !== "waiting";
  const { data: profile } = trpc.opsChat.getMyProfile.useQuery(undefined, { enabled: backgroundReady, retry: false, staleTime: 5 * 60 * 1000, ...background });
  const { data: photosData } = trpc.opsChat.getAllAgentPhotoMap.useQuery(undefined, { enabled: backgroundReady, retry: false, staleTime: 5 * 60 * 1000, ...background });
  const { data: nativeThumbtackLeads = [], isLoading: nativeThumbtackLoading } = trpc.thumbtackLead.listNative.useQuery(undefined, {
    ...ownRequest,
    enabled: isAuthenticated,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
  const { playSound, muted: notifMuted } = useNotificationSound();
  const { isLeader: isNotifLeader } = useTabLeader();
  const { data: openIssues = [] } = trpc.opsChat.listIssues.useQuery({ status: "open", limit: 12 }, { enabled: backgroundReady && layout !== "board", refetchInterval: 30_000, ...background });
  const { data: activePin } = trpc.opsChat.getChannelPin.useQuery({ channel }, { enabled: backgroundReady, refetchInterval: 30_000, ...background });
  const { data: agents = { agents: [] } } = trpc.opsChat.getAgentStatusList.useQuery(undefined, { enabled: backgroundReady, refetchInterval: 60_000, ...background });
  const { data: activeThreads = [] } = trpc.opsChat.listActiveThreads.useQuery(undefined, { enabled: backgroundReady, refetchInterval: 30_000, ...background });
  // Boards hide the numbers row and the left lists, so they skip open issues, today's bookings and the email list (owner, 2026-12-25).
  const { data: todayBookingStats } = trpc.bookings.todayStats.useQuery(undefined, {
    ...background,
    enabled: backgroundReady && layout !== "board",
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
  const { data: pendingSuperAlerts = [], isFetched: pendingSuperAlertsFetched } = trpc.opsChat.getPendingSuperAlerts.useQuery(undefined, { enabled: isAuthenticated, staleTime: 0, refetchInterval: 3_000, refetchIntervalInBackground: false, ...background });
  const { data: superAlertMessageIds = [] } = trpc.opsChat.getSuperAlertMessageIds.useQuery({ channel }, { enabled: backgroundReady, staleTime: 0, refetchInterval: 60_000, ...background });
  const { data: threadDetail } = trpc.opsChat.getThreadReplies.useQuery({ parentId: threadId ?? 0 }, { enabled: isAuthenticated && threadId !== null });
  // Threads open at once (owner, 2026-12-28: "threads taking a little long to load even with one message"): the first
  // message is already on the board, so the pane shows it straight away and the replies fill in when they arrive.
  const threadShown = useMemo(() => {
    if (threadDetail || threadId === null) return threadDetail;
    const first = channelMessages.find((message) => message.id === threadId) ?? roomMessages.find((message) => message.id === threadId);
    return first ? { parent: { id: first.id, ts: first.ts, from: first.from, role: first.role, body: first.body, mediaUrl: first.mediaUrl, quickAction: first.quickAction, threadParentId: null, metadata: first.metadata }, replies: [] } : undefined;
  }, [channelMessages, roomMessages, threadDetail, threadId]);
  const { data: smsInboxData, isLoading: smsInboxLoading } = trpc.commandCenter.listCommandChatInbox.useQuery(
    undefined,
    { enabled: isAuthenticated, staleTime: 30_000, refetchOnWindowFocus: false, refetchInterval: 15_000, ...ownRequest },
  );
  const { data: emailInboxData, isLoading: emailInboxLoading } = trpc.opsChat.listEmailInboxThreads.useQuery(
    undefined,
    { enabled: isAuthenticated && layout !== "board", staleTime: 30_000, refetchOnWindowFocus: false, refetchInterval: 15_000, ...ownRequest },
  );
  const smsInbox = useMemo(() => ((smsInboxData ?? []) as unknown as SmsInboxConversation[])
    .filter((conversation) => Boolean(conversation.leadPhone))
    .sort((left, right) => smsInboxTimestamp(right) - smsInboxTimestamp(left)), [smsInboxData]);
  const visibleSmsInbox = useMemo(() => {
    const query = smsSearch.trim().toLowerCase();
    if (!query) return smsInbox;
    return smsInbox.filter((conversation) => [
      smsConversationName(conversation),
      conversation.leadPhone,
      conversation.lastMessageText,
      conversation.aiSummary,
    ].some((value) => value?.toLowerCase().includes(query)));
  }, [smsInbox, smsSearch]);
  const emailInbox = useMemo(
    () => [...((emailInboxData?.threads ?? []) as EmailInboxThread[])].sort((left, right) => right.lastMessageAt - left.lastMessageAt),
    [emailInboxData?.threads],
  );
  const visibleEmailInbox = useMemo(() => {
    const query = smsSearch.trim().toLowerCase();
    if (!query) return emailInbox;
    return emailInbox.filter((thread) => [
      emailThreadName(thread),
      thread.senderEmail,
      thread.subject,
      thread.snippet,
    ].some((value) => value?.toLowerCase().includes(query)));
  }, [emailInbox, smsSearch]);
  // Team texts open instantly (owner-approved 2026-12-19, the same treatment as the board feed): boards show the team
  // conversations and team texts this browser saved last time at once, until the fresh ones arrive and replace them.
  // Team texts set off no sounds, pop-ups, "New messages" line or new-below count, so the saved copy can't alert again.
  // The old Command Chat page is unchanged.
  const [savedTeamConversations, setSavedTeamConversations] = useState<SmsInboxConversation[] | null>(null);
  const [savedTeamTexts, setSavedTeamTexts] = useState<TeamSmsStreamEvent[] | null>(null);
  useEffect(() => {
    if (!savedFeedUser) return;
    let current = true;
    void savedBoardFeed(savedFeedUser, SAVED_TEAM_CONVERSATIONS).then((rows) => { if (current && rows) setSavedTeamConversations(rows as SmsInboxConversation[]); });
    void savedBoardFeed(savedFeedUser, SAVED_TEAM_TEXTS).then((rows) => { if (current && rows) setSavedTeamTexts(rows as TeamSmsStreamEvent[]); });
    return () => { current = false; };
  }, [savedFeedUser]);
  const freshTeamConversations = useMemo(
    () => smsInboxData ? smsInbox.filter((conversation) => conversation.personType === "team") : null,
    [smsInbox, smsInboxData],
  );
  const teamConversationList = useMemo(
    () => freshTeamConversations ?? (layout === "board" ? savedTeamConversations : null) ?? [],
    [freshTeamConversations, layout, savedTeamConversations],
  );
  // Sorted, so the same team conversations always make the same request (the server sorts the texts by time).
  const leftTeamSmsSessionIds = useMemo(
    () => teamConversationList.map((conversation) => conversation.id).sort((left, right) => left - right),
    [teamConversationList],
  );
  const teamSmsConversations = useMemo(
    () => new Map(teamConversationList.map((conversation) => [conversation.id, conversation])),
    [teamConversationList],
  );
  // Tasks panel (owner-approved 2026-12-19): team text numbers → team name, so a cleaning team's task shows its portrait and Team tag.
  const teamPhones = useMemo(() => new Map(teamConversationList.filter((conversation) => phoneKey(conversation.leadPhone))
    .map((conversation) => [phoneKey(conversation.leadPhone), smsConversationName(conversation)] as const)), [teamConversationList]);
  // Boards ask for team texts at once, on their own (not behind the feed and the slower requests), and keep the
  // previous texts on screen while a newer list of team conversations is read. The old page waits as before.
  const teamSmsQuery = trpc.commandCenter.listInboundTeamSmsEvents.useQuery(
    { sessionIds: leftTeamSmsSessionIds },
    { enabled: (layout === "board" ? isAuthenticated : backgroundReady) && leftTeamSmsSessionIds.length > 0, staleTime: 15_000, refetchOnWindowFocus: false, refetchInterval: 15_000,
      ...(layout === "board" ? { placeholderData: (previous: TeamSmsStreamEvent[] | undefined) => previous, ...ownRequest } : background) },
  );
  const teamSmsEvents = teamSmsQuery.data ?? (layout === "board" ? savedTeamTexts : null) ?? [];
  useEffect(() => {
    if (!savedFeedUser || !freshTeamConversations) return;
    const fresh = freshTeamConversations;
    const timer = setTimeout(() => { void saveBoardFeed(savedFeedUser, SAVED_TEAM_CONVERSATIONS, fresh, keepAllRows); }, 1_000);
    return () => clearTimeout(timer);
  }, [freshTeamConversations, savedFeedUser]);
  useEffect(() => {
    if (!savedFeedUser || !teamSmsQuery.data || teamSmsQuery.isPlaceholderData) return;
    const fresh = teamSmsQuery.data;
    const timer = setTimeout(() => { void saveBoardFeed(savedFeedUser, SAVED_TEAM_TEXTS, fresh, keepAllRows); }, 1_000);
    return () => clearTimeout(timer);
  }, [savedFeedUser, teamSmsQuery.data, teamSmsQuery.isPlaceholderData]);
  // Transcripts are loaded on demand when a call card's details are opened.
  const { data: inboundVoiceCallHistory } = trpc.voice.listCalls.useQuery(
    { limit: 50, offset: 0, omitTranscripts: true },
    { enabled: backgroundReady, staleTime: 30_000, refetchInterval: 30_000, refetchIntervalInBackground: false, ...background },
  );
  const voiceCallIdentityByVapiId = useMemo(() => new Map<string, VoiceCallerIdentity>(
    (inboundVoiceCallHistory?.calls ?? [])
      .filter((call) => Boolean(call.vapiCallId))
      .map((call) => [call.vapiCallId, { callerName: call.callerName?.trim() || null, callerPhone: call.callerPhone?.trim() || null }]),
  ), [inboundVoiceCallHistory?.calls]);
  const voiceCallEvidenceByVapiId = useMemo(() => new Map<string, VoiceCallEvidence>(
    (inboundVoiceCallHistory?.calls ?? [])
      .filter((call) => Boolean(call.vapiCallId))
      .map((call) => [call.vapiCallId, { summary: call.summary, transcript: call.transcript, hasTranscript: Boolean(call.hasTranscript ?? call.transcript?.trim()), endedReason: call.endedReason, recordingUrl: call.recordingUrl }]),
  ), [inboundVoiceCallHistory?.calls]);

  const messageIds = useMemo(() => (channelMessages as ChannelMessage[]).map((message) => message.id).filter((id) => id > 0).slice(-500), [channelMessages]);
  // Command Chat part 2 (owner-approved 2026-12-12): reactions also load for the open thread's replies.
  const reactionIds = useMemo(() => Array.from(new Set([...messageIds, ...(threadDetail?.replies ?? []).map((reply) => reply.id).filter((id) => id > 0)])).slice(-900), [messageIds, threadDetail?.replies]);
  const reactionsMutation = trpc.opsChat.getReactions.useMutation();
  const [reactionRows, setReactionRows] = useState<Array<{ messageId: number; callerId: string; callerName: string; emoji: string }>>([]);
  useEffect(() => {
    if (!isAuthenticated || !reactionIds.length) {
      setReactionRows([]);
      return;
    }
    let active = true;
    void reactionsMutation.mutateAsync({ messageIds: reactionIds }).then((result) => {
      if (active) setReactionRows(result.reactions);
    }).catch(() => {
      if (active) setReactionRows([]);
    });
    return () => { active = false; };
  // message IDs determine the request; mutation identity is stable from tRPC.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, reactionIds.join(",")]);

  const sendThreadMessage = trpc.opsChat.sendMessage.useMutation();
  // Thread teammates (owner-approved 2026-12-23): Add teammate / Remove in a board thread.
  const threadTeammate = trpc.opsChat.threadTeammate.useMutation();
  const sendAwayStatusMessage = trpc.opsChat.sendMessage.useMutation();
  const setAwayStatusMutation = trpc.agents.setAwayStatus.useMutation({
    onError: () => showNotice("Away status could not be updated. Please try again."),
  });
  const toggleReaction = trpc.opsChat.toggleReaction.useMutation({
    onSuccess: () => {
      void utils.opsChat.listChannelMessages.invalidate({ channel });
      if (reactionIds.length) void reactionsMutation.mutateAsync({ messageIds: reactionIds }).then((result) => setReactionRows(result.reactions));
    },
  });
  const handleReaction = useCallback((messageId: number, emoji: string) => {
    toggleReaction.mutate({ messageId, emoji });
  }, [toggleReaction.mutate]);
  const setAwayStatus = useCallback((status: AwayStatus) => {
    const selectedStatus = status === null ? null : AWAY_STATUSES.find((option) => option.key === status) ?? null;
    setAwayStatusMutation.mutate({ status }, {
      onSuccess: () => {
        void refetchAgent();
        void utils.opsChat.getAgentStatusList.invalidate();
        const body = selectedStatus
          ? `${selectedStatus.emoji} ${profile?.name || callerName} — ${selectedStatus.label}`
          : `✅ ${profile?.name || callerName} — I'm Back`;
        sendAwayStatusMessage.mutate({
          channel: "command",
          body,
          authorName: profile?.name || callerName,
          authorRole: "office",
          quickAction: `away_status:${status ?? "back"}`,
        });
      },
    });
  }, [callerName, profile?.name, refetchAgent, sendAwayStatusMessage, setAwayStatusMutation, utils]);
  const createIssue = trpc.opsChat.createIssue.useMutation({
    onSuccess: () => {
      setModal(null);
      setIssueTitle("");
      setIssueNotes("");
      void utils.opsChat.listIssues.invalidate({ status: "open", limit: 12 });
      void utils.opsChat.listChannelMessages.invalidate({ channel: "command" });
    },
    onError: () => showNotice("Issue could not be created. Please try again."),
  });
  const setReminder = trpc.opsChat.setReminder.useMutation({ onSuccess: () => { setModal(null); setReminderBody(""); showNotice("Reminder scheduled."); } });
  const pinNote = trpc.opsChat.pinNote.useMutation({ onSuccess: () => { setModal(null); setPinBody(""); void utils.opsChat.getChannelPin.invalidate({ channel }); } });
  const dismissPin = trpc.opsChat.dismissPin.useMutation({
    onSuccess: () => {
      void utils.opsChat.getChannelPin.invalidate({ channel });
      showNotice("Pinned note removed.");
    },
    onError: (error) => showNotice(`Pinned note could not be removed: ${error.message}`),
  });
  // Command Chat part 2 (owner-approved 2026-12-12): several pins, newest first; a message can be pinned from its tools.
  const { data: commandPins = [] } = trpc.opsChat.listCommandPins.useQuery(undefined, { enabled: backgroundReady, refetchInterval: 30_000, refetchIntervalInBackground: false, ...background });
  const refreshPins = useCallback(() => {
    void utils.opsChat.listCommandPins.invalidate();
    void utils.opsChat.getChannelPin.invalidate({ channel });
  }, [channel, utils]);
  const addCommandPin = trpc.opsChat.addCommandPin.useMutation({ onSuccess: refreshPins, onError: (error) => showNotice(error.message || "That could not be pinned. Please try again.") });
  const removeCommandPin = trpc.opsChat.removeCommandPin.useMutation({ onSuccess: refreshPins, onError: (error) => { refreshPins(); showNotice(error.message || "The pin could not be removed. Please try again."); } });
  const announceBooking = trpc.opsChat.announceBooking.useMutation({ onSuccess: (result) => { setModal(null); setBookingPerson(""); setBookingAmount(""); void utils.opsChat.listChannelMessages.invalidate({ channel: "command" }); if (result.manualHeaderBooking) { void utils.bookings.todayStats.invalidate(); void utils.commandCenter.getAgentPerformance.invalidate(); } } });
  const markLeadBookedMutation = trpc.opsChat.markLeadBooked.useMutation();
  const testBridgeMutation = trpc.commandCenter.startTwilioLeadBridge.useMutation();
  const callLeadMutation = testBridgeMutation;

  const acknowledgeSuperAlert = trpc.opsChat.acknowledgeSuperAlert.useMutation({
    onSuccess: () => { void utils.opsChat.getPendingSuperAlerts.invalidate(); },
    onError: () => showNotice("Super Alert could not be acknowledged. Please try again."),
  });

  // Maya in Command Chat (owner-approved 2026-12-19): her messages, thread faces and reply previews show her photo.
  const photoMap = useMemo(() => commandAiTeam.length ? { ...(photosData?.photos ?? {}), ...Object.fromEntries(commandAiTeam.map((member) => [member.name, member.photo])) } : photosData?.photos ?? {}, [commandAiTeam, photosData?.photos]);
  // Customer conversations on every board: texts Maya sent show her name and picture (owner, 2026-12-19).
  const smsPhotoMap = useMemo(() => ({ ...photoMap, ...Object.fromEntries(COMMAND_AI_TEAM.map((member) => [member.name, member.photo])) }), [photoMap]);
  const mentionNames = useMemo(() => {
    const byFirstName: Record<string, string> = {};
    const candidateNames = new Set([...Object.keys(photoMap), ...agents.agents.map((agent) => agent.name)]);
    for (const name of Array.from(candidateNames)) {
      if (!name || name === callerName) continue;
      const firstName = name.split(" ")[0].toLowerCase();
      if (!byFirstName[firstName] || name.length > byFirstName[firstName].length) byFirstName[firstName] = name;
    }
    return Object.values(byFirstName).sort();
  }, [agents.agents, callerName, photoMap]);
  const superAlertMessageIdSet = useMemo(() => new Set(superAlertMessageIds), [superAlertMessageIds]);
  const activeSuperAlert = pendingSuperAlerts[0] ?? null;
  const todayBookingCount = todayBookingStats?.bookedCount ?? 0;
  const todayRevenue = todayBookingStats?.bookedRevenue ?? 0;
  const todayBookingDetails = todayBookingStats?.bookingDetails ?? [];
  const headerAgentPresence = useMemo(() => {
    const now = Date.now();
    return agents.agents.map((agent) => ({ ...agent, presence: commandPresenceStatus(agent, now) }));
  }, [agents.agents]);
  const [selectedAgentPerformanceId, setSelectedAgentPerformanceId] = useState<number | null>(null);
  // Clicking Maya at the top of Command Chat puts "@Maya " in the typing box (owner-approved demo, 2026-12-19).
  const [aiMentionRequest, setAiMentionRequest] = useState<{ name: string; at: number } | null>(null);
  const [agentPerformanceRange, setAgentPerformanceRange] = useState<"today" | "week" | "month">("week");
  const agentPerformanceDropdownRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (selectedAgentPerformanceId !== null) agentPerformanceDropdownRef.current?.focus();
  }, [selectedAgentPerformanceId]);
  const selectedAgentPerformanceName = headerAgentPresence.find((agent) => agent.id === selectedAgentPerformanceId)?.name ?? "";
  const { data: selectedAgentPerformance, isFetching: agentPerformanceLoading } = trpc.commandCenter.getAgentPerformance.useQuery(
    { agentId: selectedAgentPerformanceId ?? 0, agentName: selectedAgentPerformanceName, range: agentPerformanceRange },
    { enabled: isAuthenticated && selectedAgentPerformanceId !== null && selectedAgentPerformanceId > 0 && Boolean(selectedAgentPerformanceName), staleTime: 30_000, refetchInterval: 60_000 },
  );
  const rootMessages = useMemo(() => (channelMessages as ChannelMessage[]).filter((message) => !message.threadParentId), [channelMessages]);
  // After the card (owner-approved 2026-12-22): how the AI teammate who picked up each card got on (from its thread).
  const followThroughCards = useMemo(() => followThroughByCard(channelMessages as ChannelMessage[]), [channelMessages]);
  // Send it / Don't send (owner, 2026-12-30): what an AI teammate wants to send from each card, waiting for a click.
  const cardSends = useMemo(() => cardSendsByCard(channelMessages as ChannelMessage[]), [channelMessages]);
  const roomRootMessages = useMemo(() => roomMessages.filter((message) => !message.threadParentId), [roomMessages]);
  const roomMessageIds = useMemo(() => new Set(roomRootMessages.map((message) => message.id)), [roomRootMessages]);
  const pendingRootMessages = useMemo(
    () => pendingOutgoingMessages.filter((pending) => ![...rootMessages, ...roomRootMessages].some((persisted) => (
      persisted.from === pending.from
      && persisted.role === pending.role
      && persisted.body === pending.body
      && persisted.mediaUrl === pending.mediaUrl
      && Math.abs(persisted.ts - pending.ts) < 15_000
    ))),
    [pendingOutgoingMessages, rootMessages, roomRootMessages],
  );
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
    const statusById = new Map(leadSessionStatuses.map((status) => [status.id, status]));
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
  const allLeads = useMemo(() => commandLeads, [commandLeads]);
  // Leads Phase A (owner-approved 2026-12-13): who to call or answer now, calls so far and the next call, for every lead.
  const leadBoardInput = useMemo(() => ({
    leads: allLeads.slice(0, 800).map((lead) => {
      const received = lead.receivedAt ?? lead.ts;
      return { key: String(lead.id), sessionId: lead.sessionId, phone: lead.phone, receivedAtMs: Number.isFinite(received) ? Math.max(0, Math.round(received)) : Date.now(), isBooked: lead.isBooked };
    }),
    includeUnlisted: true,
  }), [allLeads]);
  const leadBoardQuery = trpc.leadBoard.board.useQuery(leadBoardInput, { enabled: backgroundReady, refetchInterval: 30_000, refetchIntervalInBackground: false, staleTime: 10_000, retry: false, ...background });
  const leadBoardData = leadBoardQuery.data;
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
  const followUpNowCount = useMemo(() => leadBoard ? followUpStream(leadQueueLeads, leadBoard).now.length : 0, [leadBoard, leadQueueLeads]);
  const selectedConversationLead = useMemo(
    () => selectedSmsConversation ? leadForConversation(selectedSmsConversation, allLeads) : null,
    [allLeads, selectedSmsConversation],
  );
  const serviceAlerts = useMemo(
    () => rootMessages.filter(isServiceAlert).sort((left, right) => right.ts - left.ts),
    [rootMessages],
  );
  const unroutedVisibleRootMessages = useMemo(
    () => [...rootMessages, ...roomRootMessages, ...pendingRootMessages].filter((message) => !isHiddenCommandNotification(message) && !isServiceAlert(message)),
    [pendingRootMessages, rootMessages, roomRootMessages],
  );
  // Board routing: ask the server which board each card and cleaner conversation is on. Saved answers come back at once
  // (the AI sorts anything new afterwards, never holding the page); the previous answer stays on screen while it refreshes.
  const routeInput = useMemo(
    () => routeRequest(rootMessages.filter((message) => !isHiddenCommandNotification(message) && !isServiceAlert(message)), (teamSmsEvents as TeamSmsStreamEvent[]).map((event) => event.sessionId)),
    [rootMessages, teamSmsEvents],
  );
  const routeItemCount = routeInput.messageIds.length + routeInput.teamSessionIds.length;
  const boardRoutingQuery = trpc.opsChat.boardRouting.useQuery(routeInput, {
    enabled: isAuthenticated && Boolean(boardKey) && !messagesLoading && routeItemCount > 0,
    placeholderData: (previous) => previous, refetchInterval: 30_000, refetchIntervalInBackground: false, retry: 1, ...ownRequest,
  });
  // Load speed (owner, 2026-12-18): draw at once with the sorting this browser last saw; the fresh answer replaces it.
  const freshRoutes = boardKey ? (boardRoutingQuery.data?.refs ?? null) as FeedRoutes | null : null;
  const rememberedRoutes = useMemo(() => boardKey ? rememberedBoardRoutes() : null, [boardKey]);
  useEffect(() => { if (freshRoutes) rememberBoardRoutes(freshRoutes); }, [freshRoutes]);
  const feedRoutes = boardKey ? freshRoutes ?? rememberedRoutes : null;
  const routingFailed = boardRoutingQuery.isError && !boardRoutingQuery.data;
  /** The fresh feed and fresh sorting are in (or not needed): the "New messages" line and "new below" count wait for them. */
  const routesFresh = !feedIsSavedCopy && roomChatFresh && (!boardKey || routeItemCount === 0 || Boolean(freshRoutes) || routingFailed);
  const routingPending = Boolean(boardKey) && routeItemCount > 0 && !feedRoutes && !routingFailed;
  const feedLoading = messagesLoading || routingPending;
  const visibleRootMessages = useMemo(
    () => boardKey ? unroutedVisibleRootMessages.filter((message) => boardShowsMessage(boardKey, message, feedRoutes, roomMessageIds, routingFailed)) : unroutedVisibleRootMessages,
    [boardKey, feedRoutes, roomMessageIds, routingFailed, unroutedVisibleRootMessages],
  );
  const visibleTeamSmsEvents = useMemo(
    () => boardKey ? (teamSmsEvents as TeamSmsStreamEvent[]).filter((event) => boardShowsTeamEvent(boardKey, event.sessionId, feedRoutes, routingFailed)) : teamSmsEvents as TeamSmsStreamEvent[],
    [boardKey, feedRoutes, routingFailed, teamSmsEvents],
  );
  // Sales board: each lead waiting on us now (Leads "Act now") arrives as a card from the board's AI lead, in place of a pop-up.
  const leadMomentEntries = useMemo<CommandTimelineEntry[]>(() => {
    if (boardKey !== "sales" || !leadBoard) return [];
    return leadQueueLeads.flatMap((lead) => {
      const entry = leadBoard.get(String(lead.id));
      if (entry?.group !== "act_now" || entry.waitingSinceMs === null || !leadMomentLine(entry.actNowReason, lead.name)) return [];
      // Placed when the card shows up (owner, 2026-12-19), so it arrives at the bottom instead of back in time.
      return [{ kind: "lead-moment" as const, id: `lead-moment-${lead.id}-${entry.actNowReason}-${entry.waitingSinceMs}`, ts: entry.cardAtMs ?? entry.waitingSinceMs,
        moment: { lead, reason: String(entry.actNowReason), followUpReason: entry.followUp?.reason ?? null } }];
    });
  }, [boardKey, leadBoard, leadQueueLeads]);
  const commandTimeline = useMemo<CommandTimelineEntry[]>(
    () => [
      ...visibleRootMessages.map((message) => ({ kind: "internal" as const, id: `channel-${message.id}`, ts: message.ts, message })),
      ...visibleTeamSmsEvents.map((event) => ({ kind: "team-sms" as const, id: `team-sms-${event.id}`, ts: event.ts, event })),
      ...leadMomentEntries,
    ].sort((left, right) => left.ts - right.ts || left.id.localeCompare(right.id)),
    [leadMomentEntries, visibleTeamSmsEvents, visibleRootMessages],
  );
  // Smooth boards (owner, 2026-12-20): a board with nothing to show until its own chat arrives shows the loading cards,
  // not an empty board, for that moment. Display only; the unread line and "new below" still wait on routesFresh.
  const boardChatStillComing = Boolean(roomChannel) && roomMessagesQuery.isLoading && !roomIsSavedCopy && commandTimeline.length === 0;
  // One set of routing controls per conversation, under its newest item on this board.
  const routeControlIds = useMemo(() => boardKey ? newestOfEachConversation(commandTimeline.map((entry) => ({
    id: entry.id,
    route: entry.kind === "internal" ? routeFor(feedRoutes, { kind: "message", id: entry.message.id }) : entry.kind === "team-sms" ? routeFor(feedRoutes, { kind: "team", sessionId: entry.event.sessionId }) : null,
  }))) : null, [boardKey, commandTimeline, feedRoutes]);
  const latestTimelineTimestamp = commandTimeline.at(-1)?.ts ?? 0;
  // Boards (owner, 2026-12-18): a confirmation reply that Maya's task card on this board already covers (same customer,
  // same text) shows as the customer's own text only, without the extra Confirmation reply card.
  // Owner-approved 2026-12-21: replies to the same confirmation make one card (the newest lists every reply in order); the
  // older ones show as the customer's own text, like a covered reply. A claimed or done card is never folded into.
  const confirmationThreads = useMemo(() => {
    if (!boardKey) return { folded: new Set<number>(), replies: new Map<number, string[]>() };
    return confirmationReplyThreads(visibleRootMessages.flatMap((message) => {
      const reply = confirmationReplyFromMessage(message);
      if (!reply) return [];
      const state = readBoardCardState(message.metadata ?? null);
      return [{ id: message.id, ts: message.ts, key: confirmationThreadKey(message.metadata, reply.phone, reply.serviceDate), text: reply.replyText,
        closed: Boolean(state.claimedBy || state.doneBy) }];
    }));
  }, [boardKey, visibleRootMessages]);
  const coveredConfirmationIds = useMemo<ReadonlySet<number>>(() => {
    if (!boardKey) return new Set();
    const covered = new Set(confirmationThreads.folded);
    const tasks = visibleRootMessages.flatMap((message) => { const ref = taskRefFromMessage(message); return ref ? [ref] : []; });
    if (!tasks.length) return covered;
    for (const message of visibleRootMessages) {
      const reply = confirmationReplyFromMessage(message);
      if (reply !== null && coveredByTask(tasks, { phone: reply.phone, ts: message.ts })) covered.add(message.id);
    }
    return covered;
  }, [boardKey, confirmationThreads, visibleRootMessages]);
  const effectiveMentionNames = useMemo(() => new Set([callerName, profile?.name].filter((name): name is string => Boolean(name))), [callerName, profile?.name]);
  const mentionPattern = useMemo(() => {
    if (!effectiveMentionNames.size) return null;
    const names = Array.from(effectiveMentionNames).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    return new RegExp(`@(${names})(?:\\b|\\s|$)`, "i");
  }, [effectiveMentionNames]);
  // Boards (owner, 2026-12-18): every teammate's @mention is blue, with the full name, in everyone's messages.
  // Display only: mention alerts and the mentions list still use mentionPattern above.
  // @Maya is blue too on Command Chat, where she can be tagged (owner, 2026-12-19).
  const displayPattern = useMemo(() => boardKey ? displayMentionPattern([...mentionNames, ...Array.from(effectiveMentionNames), ...commandAiTeam.map((member) => member.name)]) ?? mentionPattern : mentionPattern, [boardKey, commandAiTeam, effectiveMentionNames, mentionNames, mentionPattern]);
  const mentionStorageKey = useMemo(() => `cmd_lastSeenMsgId_${callerName}`, [callerName]);
  const mentionMessages = useMemo(
    () => mentionPattern ? visibleRootMessages.filter((message) => !effectiveMentionNames.has(message.from) && mentionPattern.test(message.body)) : [],
    [effectiveMentionNames, mentionPattern, visibleRootMessages],
  );
  const reactionsByMessage = useMemo(() => {
    const grouped: Record<number, Record<string, { count: number; names: string[] }>> = {};
    for (const item of reactionRows) {
      const byEmoji = grouped[item.messageId] ?? (grouped[item.messageId] = {});
      const entry = byEmoji[item.emoji] ?? (byEmoji[item.emoji] = { count: 0, names: [] });
      entry.count += 1;
      entry.names.push(item.callerName);
    }
    return grouped;
  }, [reactionRows]);
  const metrics = useMemo(() => {
    const participants = new Set(visibleRootMessages.slice(-80).map((message) => message.from)).size;
    return { mentions: unreadMentionIds.length, participants };
  }, [unreadMentionIds.length, visibleRootMessages]);
  const activeThreadCount = activeThreads.length;
  const unreadThreadCount = activeThreads.filter((thread) => thread.hasUnread).length;

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(""), 3000);
  }, []);
  // Baseboard cards (owner, 2026-12-18: "should be able to resolve it there"): open the customer's text conversation on the
  // board from a card, the same drawer the SMS list and lead cards open.
  const openSmsByPhone = useCallback((phone: string, name: string | null) => {
    const digits = normalizedLeadPhone(phone);
    const inboxConversation = digits ? smsInbox.find((conversation) => normalizedLeadPhone(conversation.leadPhone) === digits) : undefined;
    setSelectedLeadCardPhone(phone);
    setSelectedLeadCardSnapshot(null);
    setSelectedLeadCardDraft(null);
    setSelectedLeadDetail(null);
    setSelectedEmailThreadId(null);
    setSelectedSmsConversation(inboxConversation ?? { id: 0, leadName: name || phone, leadPhone: phone, leadSource: null, lastMessageText: null, lastMsgTs: null,
      lastMessageTs: null, lastSenderRole: null, hasUnanswered: false, aiSummary: null, personType: "customer", lastInboundPhoneNumberId: null, receivedAt: Date.now(), calledAt: null });
  }, [smsInbox]);
  // Board routing: Resolve / choose a board (Command Chat) or Send to Command Chat (other boards), under each
  // conversation's newest item on a Baseboard board.
  const renderRoute = useCallback((entry: CommandTimelineEntry) => {
    if (!boardKey || entry.kind === "lead-moment" || !routeControlIds?.has(entry.id)) return null;
    const route = entry.kind === "internal" ? routeFor(feedRoutes, { kind: "message", id: entry.message.id }) : routeFor(feedRoutes, { kind: "team", sessionId: entry.event.sessionId });
    const control = routeControl(boardKey, route);
    if (!control) return null;
    // Owner, 2026-12-18: "give the full context in the escalation": the newest text in that conversation.
    const digits = control.kind === "resolve" ? normalizedLeadPhone(phoneFromKey(control.key)) : "";
    const inbox = digits ? smsInbox.find((conversation) => normalizedLeadPhone(conversation.leadPhone) === digits) : undefined;
    // Who the conversation is with: its saved contact first (owner, 2026-12-19: never whoever posted last, e.g. our staff),
    // and whether an escalation's reason is the card right above (not repeated).
    const name = inbox?.leadName?.trim() || (entry.kind === "team-sms" ? entry.event.name : nameFromMetadata(entry.message.metadata));
    const sameAsCard = control.kind === "resolve" && entry.kind === "internal" && Boolean(control.reason) && entry.message.body.trim().startsWith(control.reason!.trim().slice(0, 80));
    const latest = inbox?.lastMessageText?.trim() ? { text: inbox.lastMessageText.trim(), fromCustomer: inbox.lastSenderRole === "user", ts: inbox.lastMessageTs ?? inbox.lastMsgTs ?? null } : null;
    return <BoardRouteStrip control={control} onNotice={showNotice} name={name} sameAsCard={sameAsCard} at={entry.ts} photoFor={(person) => photoMap[person] ?? null} onOpenConversation={openSmsByPhone} latest={latest} />;
  }, [boardKey, feedRoutes, openSmsByPhone, photoMap, routeControlIds, showNotice, smsInbox]);
  // Leads Phase A: a short notice when a lead texts back or calls in and nobody has answered (once per moment, not on page load).
  const seenLeadMoments = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!leadBoard) return;
    const moments = leadQueueLeads.flatMap((lead) => {
      const entry = leadBoard.get(String(lead.id));
      if (entry?.group !== "act_now" || entry.waitingSinceMs === null) return [];
      const key = `${lead.id}:${entry.actNowReason}:${entry.waitingSinceMs}`;
      const line = leadMomentLine(entry.actNowReason, lead.name, entry.followUp?.reason);
      switch (entry.actNowReason) {
        case "replied": return [{ key, text: `${lead.name} replied — needs you (Leads, Follow-ups).`, line }];
        case "missed_call": return [{ key, text: `${lead.name} called and nobody picked up — call back (Leads, Follow-ups).`, line }];
        // Lead follow-ups (owner-approved 2026-12-13): a follow-up or callback that just came due.
        case "follow_up_due": return [{ key, text: `${lead.name} — follow-up due${entry.followUp?.reason ? `: ${entry.followUp.reason}` : ""} (Leads, Follow-ups).`, line }];
        case "callback_due": return [{ key, text: `${lead.name} — callback due (Leads, Follow-ups).`, line }];
        default: return [];
      }
    });
    if (seenLeadMoments.current === null) { seenLeadMoments.current = new Set(moments.map((moment) => moment.key)); return; }
    const fresh = moments.filter((moment) => !seenLeadMoments.current!.has(moment.key));
    for (const moment of fresh) seenLeadMoments.current.add(moment.key);
    // Baseboard boards: the Sales board shows these as cards from its AI lead instead; other boards get the same words.
    if (boardKey === "sales" || !fresh.length) return;
    if (boardKey) { showNotice(fresh.length === 1 ? `${fresh[0].line ?? fresh[0].text} (Sales board)` : `${fresh.length} leads are waiting on us (Sales board).`); return; }
    showNotice(fresh.length === 1 ? fresh[0].text : `${fresh.length} leads need you now (Leads, Follow-ups).`);
  }, [boardKey, leadBoard, leadQueueLeads, showNotice]);

  // ── Command Chat, Slack-style basics (owner-approved 2026-12-12) ─────────────────────────────────────────
  const { data: chatIdentity = null } = trpc.opsChat.chatIdentity.useQuery(undefined, { enabled: isAuthenticated, staleTime: 5 * 60_000, retry: 1, ...ownRequest });
  // Card redesign (owner-approved 2026-12-18): who is signed in (for "Jo has it") and anyone's photo by name on board cards.
  const boardPeople = useMemo(() => ({ me: chatIdentity?.name ?? callerName, photoFor: (name: string) => boardPhotoFor(name, photoMap) }), [chatIdentity?.name, callerName, photoMap]);
  const { data: directInboxData, isLoading: directInboxLoading, isError: directInboxFailed } = trpc.opsChat.directMessageInbox.useQuery(undefined, { enabled: backgroundReady, refetchInterval: 60_000, refetchIntervalInBackground: false, ...background });
  const directInbox = useMemo(() => directInboxData ?? [], [directInboxData]);
  const directUnreadTotal = useMemo(() => directInbox.reduce((sum, person) => sum + person.unread, 0), [directInbox]);
  const dmOpenPerson = useMemo(() => directInbox.find((person) => person.key === dmOpenKey) ?? null, [directInbox, dmOpenKey]);
  const presenceByAgentId = useMemo(() => new Map<number, ChatPresence>(headerAgentPresence.map((agent) => [agent.id, agent.presence])), [headerAgentPresence]);
  const openDirectMessage = useCallback((key: string, focusId: number | null = null) => {
    setThreadId(null);
    setThreadDraft("");
    setDmFocusId(focusId);
    setDmOpenKey(key);
  }, []);
  const closeDirectMessage = useCallback(() => { setDmOpenKey(null); setDmFocusId(null); }, []);
  // Opening a thread closes a private conversation (and the other way round, in openDirectMessage).
  useEffect(() => {
    setThreadMedia([]);
    if (threadId !== null) { setDmOpenKey(null); setDmFocusId(null); }
    else setThreadFocusId(null);
  }, [threadId]);
  const openThreadAt = useCallback((parentId: number, focusId: number | null) => {
    setThreadFocusId(focusId);
    setThreadId(parentId);
  }, []);
  // Boards draw their newest cards first: a message that is loaded but not drawn yet is drawn, then shown.
  const revealBoardMessageRef = useRef<((messageId: number) => boolean) | null>(null);
  const focusCommandMessage = useCallback((messageId: number) => {
    const show = (element: HTMLElement) => {
      scrollWithinList(messageStreamRef.current, element, "center");
      element.classList.remove("ccc-live-flash");
      void element.offsetWidth;
      element.classList.add("ccc-live-flash");
      window.setTimeout(() => element.classList.remove("ccc-live-flash"), 2400);
    };
    const element = document.getElementById(`ccc-command-message-${messageId}`);
    if (element) { show(element); return; }
    if (revealBoardMessageRef.current?.(messageId)) {
      window.setTimeout(() => {
        const drawn = document.getElementById(`ccc-command-message-${messageId}`);
        if (drawn) show(drawn); else openThreadAt(messageId, null);
      }, 60);
      return;
    }
    openThreadAt(messageId, null); // older messages open with their context in the side panel
  }, [openThreadAt]);
  // Open on a mention card (owner-approved 2026-12-26): Command Chat on this page shows the message or its thread here.
  useEffect(() => {
    if (boardKey !== null && boardKey !== COMMAND_BOARD_KEY) return;
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<OpenMentionDetail>).detail;
      if (!detail?.messageId) return;
      event.preventDefault();
      if (detail.parentId) openThreadAt(detail.parentId, detail.messageId);
      else focusCommandMessage(detail.messageId);
    };
    window.addEventListener(OPEN_MENTION_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_MENTION_EVENT, onOpen);
  }, [boardKey, openThreadAt, focusCommandMessage]);
  const [, navigate] = useLocation();
  // A search result picked on another board (owner, 2026-12-28) arrives as ?message=<id>: once this board's messages have
  // loaded, the message is scrolled to and flashed (or opened in the side panel if it is older); the link's words then go.
  const locationSearchForMessage = useSearch();
  const boardLoaded = layout === "board" && feedQuery.isSuccess && (!roomChannel || roomMessagesQuery.isSuccess);
  useEffect(() => {
    const messageId = readOpenMessage(locationSearchForMessage);
    if (!messageId || !boardLoaded) return;
    // The board draws its messages just after they load: wait for this one (up to 2 seconds), scroll to it, then take the
    // words off the address (changing the address re-runs this and would cancel the timer).
    let tries = 0, timer = 0;
    const attempt = () => {
      if (!document.getElementById(`ccc-command-message-${messageId}`) && ++tries < 20) { timer = window.setTimeout(attempt, 100); return; }
      focusCommandMessage(messageId);
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${withoutOpenMessage(window.location.search)}${window.location.hash}`);
    };
    timer = window.setTimeout(attempt, 120);
    return () => window.clearTimeout(timer);
  }, [locationSearchForMessage, boardLoaded, focusCommandMessage]);
  const openSearchResult = useCallback((result: TeamChatSearchResult) => {
    setTeamSearchOpen(false);
    // Board search (owner, 2026-12-28): a result from another board opens on that board.
    const elsewhere = layout === "board" ? searchResultLink(result, roomChannel ?? COMMAND_BOARD_KEY) : null;
    if (elsewhere) { showBoard(elsewhere, navigate); return; }
    if (result.kind === "dm") {
      if (result.dmWithKey) { setLeftRailTab("direct"); openDirectMessage(result.dmWithKey, result.id); }
      return;
    }
    if (result.kind === "thread" && result.threadParentId) { openThreadAt(result.threadParentId, result.id); return; }
    focusCommandMessage(result.id);
  }, [focusCommandMessage, layout, navigate, openDirectMessage, openThreadAt, roomChannel]);
  const desktopAlerts = useDesktopAlerts(showNotice);
  // New-text alerts (owner-approved 2026-12-24): texts not yet opened on this computer are counted on the SMS tab and in the
  // browser tab title, like Quo's blue dot. Opening the conversation clears it; other open tabs follow.
  const [smsSeen, setSmsSeen] = useState(() => loadSmsSeenStore(typeof window === "undefined" ? null : window.localStorage?.getItem(SMS_SEEN_STORAGE_KEY), Date.now()));
  useEffect(() => {
    try { window.localStorage.setItem(SMS_SEEN_STORAGE_KEY, JSON.stringify(smsSeen)); } catch { /* storage unavailable: count stays for this page */ }
  }, [smsSeen]);
  useEffect(() => {
    const onStorage = (event: StorageEvent) => { if (event.key === SMS_SEEN_STORAGE_KEY) setSmsSeen(loadSmsSeenStore(event.newValue, Date.now())); };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const openSmsId = selectedSmsConversation?.id ?? null;
  useEffect(() => {
    if (openSmsId === null) return;
    const open = smsInbox.find((conversation) => conversation.id === openSmsId);
    if (open) setSmsSeen((store) => markSmsSeen(store, open));
  }, [openSmsId, smsInbox]);
  const smsUnreadIds = useMemo(() => unreadSmsIds(smsSeen, smsInbox), [smsInbox, smsSeen]);
  const smsUnreadCount = smsUnreadIds.length;
  // Boards' "N new texts" list (owner-approved 2026-12-24): goes up by one when a text comes in, so the list opens by itself.
  const [smsArrivals, setSmsArrivals] = useState(0);
  useUnreadTabTitle(directUnreadTotal + unreadMentionIds.length + unreadThreadCount + smsUnreadCount);

  // ── Command Chat part 2 (owner-approved 2026-12-12): "New messages", "Seen by", "Typing…", thread extras ───────
  // Smooth boards (owner-approved 2026-12-20): switching boards keeps loaded data in memory, so where you stopped reading is
  // always asked again when the board opens (as a page reload did) and the "New messages" line waits for that answer.
  const commandReadQuery = trpc.opsChat.commandReadState.useQuery(undefined, { enabled: backgroundReady && Boolean(chatIdentity), refetchOnMount: "always", refetchInterval: 20_000, refetchIntervalInBackground: false, ...background });
  const { data: commandReadState } = commandReadQuery;
  // Board numbers (owner-approved 2026-12-21): the sidebar's Command Chat number updates as soon as it is saved as seen.
  const markCommandRead = trpc.opsChat.markCommandRead.useMutation({ onSuccess: () => { void utils.opsChat.boardUnreadCounts.invalidate(); } });
  const [unreadAnchorId, setUnreadAnchorId] = useState<number | null>(null);
  const [jumpUnreadOpen, setJumpUnreadOpen] = useState(false);
  const unreadAnchorSetRef = useRef(false);
  // Boards (owner, 2026-12-18): each department board gets the same "New messages" line and notice, from where you stopped
  // reading that board (the position its sidebar number already uses). Read only.
  const { data: boardReadPosition } = trpc.opsChat.boardReadState.useQuery({ channel: (roomChannel ?? "sales") as BoardRoomChannel },
    { enabled: backgroundReady && Boolean(chatIdentity) && Boolean(roomChannel), staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false, ...background });
  const readPosition = roomChannel ? boardReadPosition : commandReadState;
  /** The board's own read position is never kept between visits (gcTime 0); Command Chat's is fetched again on every open. */
  const readPositionFresh = Boolean(roomChannel) || commandReadQuery.isFetchedAfterMount;
  // Where you stopped reading is fixed once, when the channel first loads, so the line doesn't move while you read.
  useEffect(() => {
    if (unreadAnchorSetRef.current || !readPosition || !readPositionFresh || !chatIdentity || feedLoading || !routesFresh) return;
    unreadAnchorSetRef.current = true;
    const anchor = firstUnreadMessageId(visibleRootMessages.filter((message) => message.id > 0).map((message) => ({ id: message.id, mine: isMyChatName(message.from, chatIdentity) })), readPosition.lastReadMessageId);
    setUnreadAnchorId(anchor);
    setJumpUnreadOpen(anchor !== null);
  }, [chatIdentity, feedLoading, readPosition, readPositionFresh, routesFresh, visibleRootMessages]);
  const unreadSinceCount = useMemo(() => unreadAnchorId === null ? 0 : visibleRootMessages.filter((message) => message.id >= unreadAnchorId && !isMyChatName(message.from, chatIdentity)).length, [chatIdentity, unreadAnchorId, visibleRootMessages]);
  const jumpToUnread = useCallback(() => {
    setJumpUnreadOpen(false);
    scrollWithinList(messageStreamRef.current, document.getElementById("ccc-live-unread-divider"), "start");
  }, []);
  useEffect(() => {
    const stream = messageStreamRef.current;
    if (!jumpUnreadOpen || !stream) return;
    const hideWhenSeen = () => {
      const divider = document.getElementById("ccc-live-unread-divider");
      if (!divider) return;
      const top = divider.getBoundingClientRect().top - stream.getBoundingClientRect().top;
      if (top >= 0 && top <= stream.clientHeight - 20) setJumpUnreadOpen(false);
    };
    stream.addEventListener("scroll", hideWhenSeen, { passive: true });
    return () => stream.removeEventListener("scroll", hideWhenSeen);
  }, [jumpUnreadOpen]);
  // Your read position moves forward only while the channel is on screen and scrolled to the newest message.
  // On a department board, the newest item shown there (its own chat and the cards routed to it) moves that board's position.
  const latestRootId = useMemo(() => (roomChannel ? visibleRootMessages : rootMessages).reduce((highest, message) => Math.max(highest, message.id), 0), [roomChannel, rootMessages, visibleRootMessages]);
  const markedCommandReadRef = useRef(0);
  const markCommandReadAsync = markCommandRead.mutateAsync;
  const markBoardRead = trpc.opsChat.markBoardRead.useMutation({ onSuccess: () => { void utils.opsChat.boardUnreadCounts.invalidate(); } });
  const markBoardReadAsync = markBoardRead.mutateAsync;
  // Board numbers (owner-approved 2026-12-21): opening a board counts as seeing it (once its "New messages" line is fixed,
  // so the line still shows where you left off), even if you don't scroll down. After that, new messages count as seen
  // only while you are scrolled to the newest one. The old Command Chat page is unchanged.
  const openedSeenRef = useRef(false);
  const markCommandReadIfSeen = useCallback(() => {
    if (!chatIdentity || !latestRootId) return;
    if (document.visibilityState !== "visible" || !document.hasFocus()) return;
    const openingBoard = layout === "board" && !openedSeenRef.current && unreadAnchorSetRef.current;
    if (openingBoard) openedSeenRef.current = true;
    if (latestRootId <= markedCommandReadRef.current) return;
    if (!centerFeedNearBottomRef.current && !openingBoard) return;
    markedCommandReadRef.current = latestRootId;
    const saved = roomChannel
      ? markBoardReadAsync({ channel: roomChannel as Parameters<typeof markBoardReadAsync>[0]["channel"], lastMessageId: latestRootId })
      : markCommandReadAsync({ lastMessageId: latestRootId });
    void saved.catch(() => { markedCommandReadRef.current = 0; if (openingBoard) openedSeenRef.current = false; });
  }, [chatIdentity, latestRootId, layout, markBoardReadAsync, markCommandReadAsync, roomChannel]);
  useEffect(() => {
    if (!backgroundReady) return;
    const soon = window.setTimeout(markCommandReadIfSeen, 1_500);
    const every = window.setInterval(markCommandReadIfSeen, 5_000);
    window.addEventListener("focus", markCommandReadIfSeen);
    document.addEventListener("visibilitychange", markCommandReadIfSeen);
    return () => {
      window.clearTimeout(soon);
      window.clearInterval(every);
      window.removeEventListener("focus", markCommandReadIfSeen);
      document.removeEventListener("visibilitychange", markCommandReadIfSeen);
    };
  }, [backgroundReady, markCommandReadIfSeen]);
  // Boards (owner, 2026-12-18): back after a minute or more away (another tab or window) → the "New messages" line moves to
  // the first thing you missed and the notice comes back ("3 new messages since you were away").
  const awayRef = useRef<{ at: number; readUpTo: number } | null>(null);
  useEffect(() => {
    if (layout !== "board" || !chatIdentity) return;
    const leave = () => {
      if (awayRef.current) return;
      awayRef.current = { at: Date.now(), readUpTo: Math.max(markedCommandReadRef.current, readPosition?.lastReadMessageId ?? 0) };
    };
    const back = () => {
      if (document.visibilityState !== "visible") return;
      const away = awayRef.current;
      awayRef.current = null;
      if (!away || !away.readUpTo || Date.now() - away.at < AWAY_MS) return;
      const anchor = firstUnreadMessageId(visibleRootMessages.filter((message) => message.id > 0).map((message) => ({ id: message.id, mine: isMyChatName(message.from, chatIdentity) })), away.readUpTo);
      if (anchor === null) return;
      setUnreadAnchorId(anchor);
      setJumpUnreadOpen(true);
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") leave(); else back(); };
    window.addEventListener("blur", leave);
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [chatIdentity, layout, readPosition, visibleRootMessages]);
  // Boards: anything new that lands below while you're scrolled up (AI cards too) → "2 new messages ↓" until you look.
  const boardLatestSeenRef = useRef<number | null>(null);
  useEffect(() => {
    if (layout !== "board" || feedLoading || !chatIdentity || !routesFresh) return;
    const real = visibleRootMessages.filter((message) => message.id > 0);
    const latest = real.reduce((highest, message) => Math.max(highest, message.id), 0);
    const previous = boardLatestSeenRef.current;
    boardLatestSeenRef.current = Math.max(previous ?? 0, latest);
    if (previous === null || latest <= previous) return;
    const added = real.filter((message) => message.id > previous && !isMyChatName(message.from, chatIdentity)).length;
    if (added && !centerFeedNearBottomRef.current) setBoardNewBelow((count) => count + added);
  }, [chatIdentity, feedLoading, layout, routesFresh, visibleRootMessages]);
  const showBoardNewBelow = useCallback(() => {
    setBoardNewBelow(0);
    const stream = messageStreamRef.current;
    if (!stream) return;
    requestAnimationFrame(() => { stream.scrollTop = stream.scrollHeight; centerFeedNearBottomRef.current = true; });
  }, []);
  // "Seen by" under your newest channel message (when it is one of the last ten).
  const commandSeenBy = useMemo(() => {
    if (roomChannel || !chatIdentity || !commandReadState) return null;
    const recent = visibleRootMessages.filter((message) => message.id > 0).slice(-10);
    const mine = [...recent].reverse().find((message) => isMyChatName(message.from, chatIdentity));
    if (!mine) return null;
    const names = commandReadState.readers.filter((reader) => reader.lastReadMessageId >= mine.id).map((reader) => reader.name);
    return names.length ? { messageId: mine.id, names } : null;
  }, [chatIdentity, commandReadState, roomChannel, visibleRootMessages]);
  const commandTypers = useTypers(roomChannel ?? "command", backgroundReady);
  // Threads: opening one marks it read; "Seen by" under your newest reply; photos and files in replies.
  const [threadMedia, setThreadMedia] = useState<string[]>([]);
  const markThreadRead = trpc.opsChat.markRead.useMutation();
  const markThreadReadAsync = markThreadRead.mutateAsync;
  const threadMarkedRef = useRef("");
  // The highest reply number, not the newest by time: unread compares numbers (owner, 2026-12-27).
  const threadLatestId = (threadDetail?.replies ?? []).reduce((max, reply) => Math.max(max, reply.id), 0) || (threadDetail?.parent?.id ?? 0);
  useEffect(() => {
    if (threadId === null || threadDetail?.parent?.id !== threadId || !threadLatestId || document.visibilityState !== "visible") return;
    const marker = `${threadId}:${threadLatestId}`;
    if (threadMarkedRef.current === marker) return;
    threadMarkedRef.current = marker;
    // The sidebar's Threads number and the Threads list drop right away too (owner, 2026-12-27), not at the next minute check.
    void markThreadReadAsync({ lastMessageId: threadLatestId, channel: `thread:${threadId}` }).then(() => Promise.all([utils.opsChat.listActiveThreads.invalidate(), utils.opsChat.threadsUnreadCount.invalidate(), utils.opsChat.threadsInbox.invalidate()])).catch(() => { threadMarkedRef.current = ""; });
  }, [markThreadReadAsync, threadDetail?.parent?.id, threadId, threadLatestId, utils]);
  const myLastThreadReplyId = useMemo(() => {
    if (!threadDetail?.parent || threadDetail.parent.id !== threadId) return 0;
    const mine = [...threadDetail.replies].reverse().find((reply) => reply.from === callerName || isMyChatName(reply.from, chatIdentity));
    return mine?.id ?? 0;
  }, [callerName, chatIdentity, threadDetail, threadId]);
  const { data: threadSeenData } = trpc.opsChat.getSeenByBulk.useQuery({ messageIds: myLastThreadReplyId ? [myLastThreadReplyId] : [], channel: `thread:${threadId ?? 0}` }, { enabled: threadId !== null && myLastThreadReplyId > 0, refetchInterval: 20_000, refetchIntervalInBackground: false, ...background });
  const threadSeenBy = useMemo(() => myLastThreadReplyId && threadSeenData?.reads.length ? { messageId: myLastThreadReplyId, names: threadSeenData.reads.map((read) => read.callerName) } : null, [myLastThreadReplyId, threadSeenData]);
  const pinnedMessageIds = useMemo(() => new Map((commandPins as ChatPin[]).filter((pin) => pin.messageId).map((pin) => [pin.messageId!, pin.id])), [commandPins]);
  const addCommandPinMutate = addCommandPin.mutate;
  const removeCommandPinMutate = removeCommandPin.mutate;
  // A tapped answer in an AI teammate's "Needs you" box (owner-approved 2026-12-27): a reply in that thread, like typing it.
  const sendQuickReply = trpc.opsChat.sendMessage.useMutation();
  const quickReply = useCallback(async (threadParentId: number, text: string) => {
    try {
      await sendQuickReply.mutateAsync({ channel, body: text, authorName: profile?.name || callerName, authorRole: "office", threadParentId });
      void utils.opsChat.getThreadReplies.invalidate({ parentId: threadParentId });
      void utils.opsChat.listChannelMessages.invalidate({ channel });
    } catch (error) {
      showNotice("Message could not be sent. Please try again.");
      throw error;
    }
  }, [callerName, channel, profile?.name, sendQuickReply, showNotice, utils]); // eslint-disable-line react-hooks/exhaustive-deps
  const chatExtras = useMemo<CommandChatExtras>(() => ({
    mentionPattern: displayPattern,
    mentionNames,
    reactionsByMessage,
    onReaction: handleReaction,
    pinnedMessageIds,
    onPinMessage: (messageId) => addCommandPinMutate({ messageId }, { onSuccess: () => showNotice("Pinned to the top of the channel.") }),
    onUnpin: (pinId) => removeCommandPinMutate({ pinId }),
    onOpenPhoto: setLightboxUrl,
    onNotice: showNotice,
    threadMedia,
    setThreadMedia,
    threadSeenBy,
    onQuickReply: quickReply,
  }), [addCommandPinMutate, displayPattern, handleReaction, mentionNames, pinnedMessageIds, quickReply, reactionsByMessage, removeCommandPinMutate, showNotice, threadMedia, threadSeenBy]);
  const claimCommandLead = trpc.opsChat.claimLead.useMutation({
    onSuccess: (result, variables) => {
      if (!result.success) {
        setOptimisticClaimedBy((current) => ({ ...current, [variables.messageId]: result.alreadyClaimedBy ?? null }));
        showNotice(`Already claimed by ${result.alreadyClaimedBy ?? "another agent"}`);
        void Promise.all([
          utils.opsChat.listChannelMessages.invalidate({ channel }),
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
        utils.opsChat.listChannelMessages.invalidate({ channel }),
        utils.thumbtackLead.listNative.invalidate(),
        utils.leadBoard.board.invalidate(),
      ]).finally(() => setOptimisticClaimedBy((current) => {
        const { [variables.messageId]: _removed, ...next } = current;
        return next;
      }));
    },
    onError: (error, variables) => {
      setOptimisticClaimedBy((current) => {
        const next = { ...current };
        delete next[variables.messageId];
        return next;
      });
      showNotice(`Lead claim failed: ${error.message}`);
    },
  });
  const unclaimCommandLead = trpc.opsChat.unclaimLead.useMutation();
  const claimLeadFromQueue = useCallback((lead: CommandLead) => {
    if (lead.claimedBy || claimCommandLead.isPending || unclaimCommandLead.isPending) return;
    setOptimisticClaimedBy((current) => ({ ...current, [lead.id]: callerName }));
    const foundSessionId = leadClaimRoute(lead).claimFoundSessionId;
    claimCommandLead.mutate({ messageId: lead.id, ...(lead.sessionId ? { sessionId: lead.sessionId } : {}),
      ...(lead.negotiationId ? { nativeNegotiationId: lead.negotiationId } : {}),
      ...(foundSessionId ? { foundSessionId } : {}) });
  }, [callerName, claimCommandLead, claimCommandLead.isPending, unclaimCommandLead.isPending]);
  const unclaimLeadFromQueue = useCallback(async (lead: CommandLead) => {
    if (!lead.claimedBy || unclaimCommandLead.isPending) return;
    setOptimisticClaimedBy((current) => ({ ...current, [lead.id]: null }));
    try {
      const route = leadClaimRoute(lead);
      await unclaimCommandLead.mutateAsync({ messageId: route.unclaimMessageId ?? lead.id, ...(lead.sessionId ? { sessionId: lead.sessionId } : {}),
        ...(route.unclaimFoundSessionId ? { foundSessionId: route.unclaimFoundSessionId } : {}) });
      await Promise.all([
        utils.opsChat.listChannelMessages.invalidate({ channel }),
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
  }, [channel, showNotice, unclaimCommandLead, utils]);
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
        authorName: profile?.name || callerName,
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
  }, [announceBooking, callerName, commandLeadSessionIds, markLeadBookedMutation, profile?.name, showNotice, utils]);
  const requestLeadBooked = useCallback((lead: CommandLead) => {
    if (lead.isBooked || !lead.sessionId || markLeadBookedMutation.isPending) return;
    setLeadBookingDraft({ lead, amount: "", error: "" });
  }, [markLeadBookedMutation.isPending]);
  const unbookLeadMutation = trpc.opsChat.unbookLead.useMutation();
  const unbookLeadFromQueue = useCallback(async (lead: CommandLead) => {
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
  const callLeadFromQueue = useCallback(async (lead: CommandLead) => {
    if (!lead.phone || callLeadMutation.isPending) return;
    try {
      await callLeadMutation.mutateAsync({ leadPhone: lead.phone, leadName: lead.name, sessionId: lead.sessionId });
      showNotice(`Office bridge started for ${lead.name}.`);
    } catch (error) {
      showNotice(error instanceof Error ? `Call could not be started: ${error.message}` : "Call could not be started.");
    }
  }, [callLeadMutation, showNotice]);
  const testBridgeFromQueue = useCallback(async (lead: CommandLead) => {
    if (!lead.phone || testBridgeMutation.isPending) return;
    try {
      await testBridgeMutation.mutateAsync({ leadPhone: lead.phone, leadName: lead.name, sessionId: lead.sessionId });
      showNotice(`Office bridge started for ${lead.name}.`);
    } catch (error) {
      showNotice(error instanceof Error ? `Office bridge could not start: ${error.message}` : "Office bridge could not start.");
    }
  }, [showNotice, testBridgeMutation]);

  const openSmsDrawerFromTask = useCallback((task: CustomerTask) => {
    if ("call" in task) return; // TaskCard opens its canonical call evidence locally.
    if ("email" in task) {
      if (!task.email.threadId) { showNotice("This task's linked conversation is unavailable."); return; }
      setSelectedLeadCardPhone(null);
      setSelectedLeadCardDraft(null);
      setSelectedLeadCardSnapshot(null);
      setSelectedLeadDetail(null);
      setSelectedSmsConversation(null);
      setSelectedEmailThreadId(task.email.threadId);
      return;
    }
    if (task.sessionId === null) { showNotice("This task has no text conversation."); return; }
    const conversation = taskConversation(task, smsInbox);
    if (!conversation) { showNotice("This task's linked conversation is unavailable."); return; }
    setSelectedLeadCardPhone(null);
    setSelectedLeadCardDraft(null);
    setSelectedLeadCardSnapshot(null);
    setSelectedLeadDetail(null);
    setSelectedEmailThreadId(null);
    setSelectedSmsConversation(conversation);
  }, [showNotice, smsInbox]);

  // Texts search bar on the boards (owner-approved 2026-12-22): a text picked there opens in the same reply drawer as a row
  // of the SMS list above (same send, same AI draft, same AI pause).
  const openSmsFromBoardTexts = useCallback((conversation: BoardTextConversation) => {
    setSelectedLeadCardPhone(null); setSelectedLeadCardDraft(null); setSelectedLeadCardSnapshot(null);
    setSelectedSmsConversation(conversation as SmsInboxConversation);
  }, []);
  // A text picked in the top bar search on another page (owner, 2026-12-22: "put texts on everything") arrives as a link
  // and opens here in the same reply drawer once the text list has loaded; the link's words are then taken off the address.
  const locationSearch = useSearch();
  useEffect(() => {
    const request = readOpenText(locationSearch);
    if (!request || !smsInboxData) return;
    const conversation = openTextConversation(smsInbox, request);
    if (conversation) openSmsFromBoardTexts(conversation);
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${withoutOpenText(window.location.search)}${window.location.hash}`);
  }, [locationSearch, smsInboxData, smsInbox, openSmsFromBoardTexts]);
  // A teammate asked on another board (agents asking each other, owner-approved 2026-12-23): "Open the card" arrives here
  // with the card's thread to open; the link's words are then taken off the address.
  useEffect(() => {
    const thread = readOpenThread(locationSearch);
    if (!thread) return;
    setThreadId(thread);
    // On the boards the open thread stays in the address (owner-approved 2026-12-23), so the link is kept there.
    if (layout !== "board") window.history.replaceState(window.history.state, "", `${window.location.pathname}${withoutOpenThread(window.location.search)}${window.location.hash}`);
  }, [locationSearch, layout]);
  // A name under Direct messages, or a private message in the bell (owner, 2026-12-25: "Fix board DM links"), arrives
  // here as ?dm=<staff number> and opens that conversation in the side panel; the number is then taken off the address.
  useEffect(() => {
    if (layout !== "board") return;
    const agentId = readOpenDm(locationSearch);
    if (!agentId || !directInboxData) return;
    const person = directInboxData.find((entry) => entry.agentId === agentId);
    if (person) openDirectMessage(person.key);
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${withoutOpenDm(window.location.search)}${window.location.hash}`);
  }, [locationSearch, layout, directInboxData, openDirectMessage]);
  const openSmsDrawerFromLead = useCallback((lead: CommandLead) => {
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
    setSelectedSmsConversation(inboxConversation ?? {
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
    });
  }, [showNotice, smsInbox]);

  // "Leads right now" card (owner-approved 2026-12-24): tapping a face opens the lead's texts in the existing drawer.
  const openPipelineLead = useCallback((lead: PipelineLeadView) => openSmsDrawerFromLead(pipelineLeadToCommandLead(lead)), [openSmsDrawerFromLead]);

  // Sales board: a lead waiting on us, introduced by the board's AI lead, with the same buttons the Leads column has.
  const renderLeadMoment = useCallback((moment: LeadMoment, ts: number) => {
    const salesLead = boardTeam("sales")[0];
    const chip = moment.reason === "replied" ? "Replied" : moment.reason === "missed_call" ? "Missed call" : moment.reason === "callback_due" ? "Callback due" : "Follow-up due";
    // Card redesign (owner-approved 2026-12-18): the shared frame with the lead's details in the grey box, Open texts,
    // Open lead, Call on missed calls and callbacks, and the Leads page's own Claim. Rafael's AI writes the line.
    const agent = salesLead?.name ?? "Rafael";
    const status = [leadMomentLine(moment.reason, moment.lead.name, moment.followUpReason), `Lead: ${moment.lead.name} from ${moment.lead.sourceLabel || "a lead source"} (${chip}).`,
      leadFacts(moment.lead).map(([label, value]) => `${label}: ${value}`).join("; "),
      moment.lead.isBooked ? "They booked." : moment.lead.claimedBy ? `${cardFirstName(moment.lead.claimedBy)} has it.` : "Nobody has it yet."].filter(Boolean).join(" ");
    return <BoardDelivered name={agent} photo={salesLead?.photo ?? null} time={feedTime(ts)} line={<AgentNoteLine subject={`Lead: ${chip}`} agent={agent} status={status} phone={moment.lead.phone || null} since={ts} cardId={`lead:${moment.lead.id}:${moment.reason}:${ts}`} />}>
      <BoardLeadMoment lead={moment.lead} chip={chip} callable={moment.reason === "missed_call" || moment.reason === "callback_due"}
        onTexts={() => openSmsDrawerFromLead(moment.lead)} onOpen={() => setSelectedLeadDetail(moment.lead)} onClaim={() => claimLeadFromQueue(moment.lead)} />
    </BoardDelivered>;
  }, [openSmsDrawerFromLead, claimLeadFromQueue]);

  const addPendingOutgoingMessage = useCallback((message: ChannelMessage) => {
    scrollAfterSendRef.current = true;
    setUnreadAnchorId(null);
    setJumpUnreadOpen(false);
    setPendingOutgoingMessages((current) => [...current, message]);
  }, []);

  const restoreFailedOutgoingMessage = useCallback((messageId: number) => {
    setPendingOutgoingMessages((current) => current.filter((message) => message.id !== messageId));
    showNotice("Message could not be sent. Please try again.");
  }, [showNotice]);

  const showIncomingCommandMessage = useCallback((from: string) => {
    if (incomingCommandMessageTimer.current) clearTimeout(incomingCommandMessageTimer.current);
    setIncomingCommandMessage({ from });
    incomingCommandMessageTimer.current = setTimeout(() => setIncomingCommandMessage(null), 6000);
  }, []);

  const dismissIncomingCommandMessage = useCallback(() => {
    if (incomingCommandMessageTimer.current) clearTimeout(incomingCommandMessageTimer.current);
    setIncomingCommandMessage(null);
    const stream = messageStreamRef.current;
    if (!stream) return;
    requestAnimationFrame(() => {
      stream.scrollTop = stream.scrollHeight;
      centerFeedNearBottomRef.current = true;
    });
  }, []);

  const startQuotedReply = useCallback((message: ChannelMessage) => {
    setReplyTarget({ id: message.id, body: message.body, author: message.from });
  }, []);

  const clearQuotedReply = useCallback((messageId?: number) => {
    setReplyTarget((current) => !messageId || current?.id === messageId ? null : current);
  }, []);

  // Load speed (owner, 2026-12-18): a board draws its newest cards first and older ones as you scroll up.
  const [boardOldestDrawn, setBoardOldestDrawn] = useState<string | null>(null);
  const boardTimelineKeys = useMemo(() => commandTimeline.map((entry) => entry.id), [commandTimeline]);
  const boardEntryKeyFor = useCallback((messageId: number | null | undefined) => {
    if (messageId === null || messageId === undefined) return null;
    return commandTimeline.find((entry) => entry.kind === "internal" && entry.message.id === messageId)?.id ?? null;
  }, [commandTimeline]);
  const boardDrawFrom = layout !== "board" ? 0 : boardDrawStart({
    keys: boardTimelineKeys, oldestDrawn: boardOldestDrawn, firstDraw: BOARD_FIRST_DRAW,
    mustShow: [boardEntryKeyFor(unreadAnchorId), boardEntryKeyFor(boardKey ? savedBoardSpot(boardKey)?.messageId : null)],
  });
  const drawnTimeline = useMemo(() => boardDrawFrom > 0 ? commandTimeline.slice(boardDrawFrom) : commandTimeline, [boardDrawFrom, commandTimeline]);
  // Keep drawing from the same oldest card once the board has settled, so new cards never push cards off the top.
  useEffect(() => {
    if (layout !== "board" || feedLoading || !routesFresh || boardOldestDrawn !== null) return;
    const first = commandTimeline[boardDrawFrom];
    if (first) setBoardOldestDrawn(first.id);
  }, [boardDrawFrom, boardOldestDrawn, commandTimeline, feedLoading, layout, routesFresh]);
  const olderDrawPendingRef = useRef<{ height: number; top: number } | null>(null);
  const showOlderBoardCards = useCallback((reachBack = BOARD_DRAW_MORE, toKey?: string) => {
    const stream = messageStreamRef.current;
    if (!stream || boardDrawFrom <= 0 || olderDrawPendingRef.current) return false;
    const target = toKey ? Math.min(boardTimelineKeys.indexOf(toKey), boardDrawFrom) : Math.max(0, boardDrawFrom - reachBack);
    if (target < 0 || target >= boardDrawFrom) return false;
    olderDrawPendingRef.current = { height: stream.scrollHeight, top: stream.scrollTop };
    setBoardOldestDrawn(boardTimelineKeys[target]);
    return true;
  }, [boardDrawFrom, boardTimelineKeys]);
  // Older cards added above: keep the cards you were looking at where they were (unless the browser already did).
  useLayoutEffect(() => {
    const pending = olderDrawPendingRef.current;
    const stream = messageStreamRef.current;
    olderDrawPendingRef.current = null;
    if (!pending || !stream) return;
    if (Math.abs(stream.scrollTop - pending.top) < 2) stream.scrollTop = pending.top + (stream.scrollHeight - pending.height);
  }, [boardDrawFrom]);
  revealBoardMessageRef.current = (messageId) => {
    const key = boardEntryKeyFor(messageId);
    return key ? showOlderBoardCards(0, key) : false;
  };

  const trackCommandFeedScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const stream = event.currentTarget;
    if (layout === "board" && stream.scrollTop < BOARD_DRAW_MORE_AT_PX) showOlderBoardCards();
    const nearBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 250;
    centerFeedNearBottomRef.current = nearBottom;
    if (nearBottom) setBoardNewBelow((count) => count ? 0 : count);
    if (nearBottom && incomingCommandMessage) {
      if (incomingCommandMessageTimer.current) clearTimeout(incomingCommandMessageTimer.current);
      setIncomingCommandMessage(null);
    }
  }, [incomingCommandMessage, layout, showOlderBoardCards]);

  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    if (incomingCommandMessageTimer.current) clearTimeout(incomingCommandMessageTimer.current);
  }, []);

  useEffect(() => {
    const intervalId = setInterval(() => {
      const nextDate = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
      setTodayDateStr((currentDate) => currentDate === nextDate ? currentDate : nextDate);
    }, 60_000);
    return () => clearInterval(intervalId);
  }, []);

  useEffect(() => {
    let lastSeenId = 0;
    try { lastSeenId = Number.parseInt(localStorage.getItem(mentionStorageKey) ?? "0", 10) || 0; } catch { /* browser storage is optional */ }
    setUnreadMentionIds(mentionMessages.filter((message) => message.id > lastSeenId).map((message) => message.id));
  }, [mentionMessages, mentionStorageKey]);

  // Live signals reload only what they can change, spread over 0–3 seconds and gathered into one refresh per screen
  // (owner-approved 2026-12-23, ../baseboard/liveRefresh). Urgent alerts and anything a person does still reload at once.
  const refreshFeed = () => liveRefresh.request(`feed:${channel}`, () => refreshChannelFeed(utils, channel, liveBoard));
  // Live board updates: a board's own team chat follows its live signal too (it used to rely on its 8-second check).
  const refreshRoom = () => { const room = roomChannel; if (liveBoard && room && room !== channel) liveRefresh.request(`feed:${room}`, () => refreshChannelFeed(utils, room, true)); };
  useEffect(() => {
    if (!liveBoard || !isAuthenticated) return;
    let hiddenAt: number | null = document.hidden ? Date.now() : null;
    const onVisibility = () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      if (away < LIVE_BOARD_AWAY_CATCH_UP_MS) return;
      void refreshChannelFeed(utils, channel, true);
      if (roomChannel && roomChannel !== channel) void refreshChannelFeed(utils, roomChannel, true);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [liveBoard, isAuthenticated, channel, roomChannel, utils]);
  const refreshTaskLists = () => {
    // Only the task lists a new card can change (not who is signed in, recordings or the booking-source list).
    liveRefresh.request("tasks:list", () => utils.claudeCustomerTasks.list.invalidate());
    liveRefresh.request("tasks:versions", () => utils.claudeCustomerTasks.bookingActionVersions.invalidate());
    liveRefresh.request("tasks:visits", () => utils.claudeCustomerTasks.bookingActionVisits.invalidate());
  };
  useOpsStream({
    onNewMessage: (updatedChannel, _jobId, threadParentId) => {
      if (!updatedChannel || updatedChannel === channel) refreshFeed();
      if (!updatedChannel || updatedChannel === roomChannel) refreshRoom();
      if (!updatedChannel || updatedChannel === "command") {
        refreshTaskLists();
        liveRefresh.request("today-stats", () => utils.bookings.todayStats.invalidate());
        if (selectedAgentPerformanceId !== null) liveRefresh.request("agent-performance", () => utils.commandCenter.getAgentPerformance.invalidate());
      }
      liveRefresh.request("active-threads", () => utils.opsChat.listActiveThreads.invalidate());
      liveRefresh.request("channel-counts", () => utils.opsChat.getChannelCounts.invalidate());
      // A teammate's reply just landed: their "typing" goes away (owner-approved 2026-12-20).
      liveRefresh.request("typing", () => utils.opsChat.getTyping.invalidate());
      // Command Chat (owner-approved 2026-12-12): private messages say only "something changed"; each person reloads their own.
      if (updatedChannel === "dm") {
        liveRefresh.request("dm-inbox", () => utils.opsChat.directMessageInbox.invalidate());
        liveRefresh.request("dm-conversation", () => utils.opsChat.directMessageConversation.invalidate());
      }
      const openThread = threadId;
      // A board's open thread also refreshes on its own board's signal, e.g. Grant answering in a Schedule thread (owner, 2026-12-23).
      if (openThread !== null && (!updatedChannel || updatedChannel === "command" || updatedChannel === roomChannel) && signalMayChangeThread(openThread, threadParentId)) {
        liveRefresh.request(`thread:${openThread}`, () => utils.opsChat.getThreadReplies.invalidate({ parentId: openThread }));
      }
    },
    onLeadUpdate: () => {
      liveRefresh.request("sms-inbox", () => utils.commandCenter.listCommandChatInbox.invalidate());
      const teamSmsSessionIds = leftTeamSmsSessionIds;
      if (teamSmsSessionIds.length) liveRefresh.request("team-sms", () => utils.commandCenter.listInboundTeamSmsEvents.invalidate({ sessionIds: teamSmsSessionIds }));
      const openConversationId = selectedSmsConversation?.id;
      if (openConversationId) liveRefresh.request(`sms-conversation:${openConversationId}`, () => utils.leads.getCsConversation.invalidate({ sessionId: openConversationId }));
    },
    onGmailNewMessages: () => {
      liveRefresh.request("email-inbox", () => utils.opsChat.listEmailInboxThreads.invalidate());
      const openEmailThreadId = selectedEmailThreadId;
      if (openEmailThreadId) {
        liveRefresh.request(`email-thread:${openEmailThreadId}`, () => utils.gmail.getThread.invalidate({ threadId: openEmailThreadId }));
        liveRefresh.request(`email-draft:${openEmailThreadId}`, () => utils.opsChat.getEmailDraftByThreadId.invalidate({ threadId: openEmailThreadId }));
      }
    },
    onReactionUpdate: () => {
      if (reactionIds.length) void reactionsMutation.mutateAsync({ messageIds: reactionIds }).then((result) => setReactionRows(result.reactions));
    },
    onReminderUpdate: () => refreshFeed(),
    onSuperAlert: () => {
      void utils.opsChat.getPendingSuperAlerts.invalidate();
      void utils.opsChat.getSuperAlertMessageIds.invalidate({ channel });
    },
    onTaskUpdate: () => { refreshTaskLists(); refreshFeed(); },
    onConnected: ({ caughtUp }) => {
      // Caught up (live board updates): every signal missed while disconnected was just replayed and refreshed what it
      // changed, so nothing is reloaded in full.
      if (!caughtUp) {
        void utils.claudeCustomerTasks.invalidate();
        // While the feed is still waiting for this first connection it has not fetched yet, so this is a no-op and
        // the fetch it is about to start is the only one; after a timeout or on a reconnect it reloads as before.
        void utils.opsChat.listChannelMessages.invalidate({ channel });
      }
      setFeedStreamGate((gate) => gate === "waiting" ? "connected" : gate);
    },
  }, { enabled: isAuthenticated, label: "CommandChatExactLive", catchUp: liveBoard });

  // The exact Command Chat already owns the command-channel query, so use it for
  // the established alert behavior rather than introducing a second watcher.
  useEffect(() => {
    if (!isAuthenticated) {
      lastSeenCommandMsgIdRef.current = undefined;
      return;
    }
    if (feedIsSavedCopy) return;
    const realMessages = (channelMessages as ChannelMessage[]).filter((message) => message.id > 0);
    if (!realMessages.length) return;
    const currentMaxId = Math.max(...realMessages.map((message) => message.id));
    if (lastSeenCommandMsgIdRef.current === undefined) {
      // First load — initialize silently so historical leads never alert.
      lastSeenCommandMsgIdRef.current = currentMaxId;
      return;
    }
    if (currentMaxId > lastSeenCommandMsgIdRef.current) {
      const newLeads = realMessages.filter(
        (message) => message.id > lastSeenCommandMsgIdRef.current! && message.quickAction === "new_lead",
      );
      const newHumanMessages = realMessages.filter((message) => (
        message.id > lastSeenCommandMsgIdRef.current!
        && message.quickAction === null
        && !effectiveMentionNames.has(message.from)
      ));
      if (newLeads.length > 0 && isNotifLeader && !notifMuted && LEAD_SOUND_ON) {
        try {
          const audio = new Audio(LEAD_ALERT_URL);
          audio.volume = 0.75;
          audio.play().catch(() => {});
        } catch {}
      } else if (newHumanMessages.length > 0 && isNotifLeader && !notifMuted) {
        playSound();
      }
      if (newHumanMessages.length > 0 && !centerFeedNearBottomRef.current) {
        showIncomingCommandMessage(newHumanMessages.at(-1)!.from);
      }
      lastSeenCommandMsgIdRef.current = currentMaxId;
    }
  }, [channelMessages, effectiveMentionNames, feedIsSavedCopy, isAuthenticated, isNotifLeader, notifMuted, playSound, showIncomingCommandMessage]);

  // Desktop pop-ups (owner-approved 2026-12-12): only in the leader tab, only when switched on, never for what
  // was already there when the page opened, and only while Command Chat is in the background.
  const alertChannelSinceRef = useRef<number | undefined>(undefined);
  const alertDmSeenRef = useRef<Map<string, number> | null>(null);
  const alertSuperSeenRef = useRef<Set<number> | null>(null);
  const notifyDesktop = desktopAlerts.notify;
  const desktopAlertsOn = desktopAlerts.enabled && isNotifLeader;
  // Every new customer or cleaner text (owner-approved 2026-12-24): the existing message sound (one tab only, mute respected)
  // and a desktop pop-up when switched on. Nothing that was already there when the page opened; never staff or AI replies.
  const smsAlertSnapshotRef = useRef<SmsAlertSnapshot | null>(null);
  useEffect(() => {
    if (!isAuthenticated || !smsInboxData) return;
    const { next, arrived } = newIncomingTexts(smsAlertSnapshotRef.current, smsInbox);
    smsAlertSnapshotRef.current = next;
    if (!arrived.length) return;
    const watching = document.visibilityState === "visible" && document.hasFocus();
    // No sound for the conversation already open in front of you.
    if (isNotifLeader && !notifMuted && arrived.some((conversation) => !(watching && conversation.id === openSmsId))) playSound();
    if (arrived.some((conversation) => !(watching && conversation.id === openSmsId))) setSmsArrivals((count) => count + 1);
    if (!desktopAlertsOn) return;
    for (const conversation of arrived.slice(0, 3)) {
      notifyDesktop({ title: `Text from ${smsConversationName(conversation)}`, body: firstLine(conversation.lastMessageText ?? ""), tag: `cmd-sms-${conversation.id}-${smsInboxTimestamp(conversation)}`,
        onClick: () => { setLeftRailTab("sms"); setSelectedEmailThreadId(null); setSelectedLeadCardPhone(null); setSelectedLeadCardDraft(null); setSelectedLeadCardSnapshot(null); setSelectedSmsConversation(conversation); } });
    }
  }, [desktopAlertsOn, isAuthenticated, isNotifLeader, notifMuted, notifyDesktop, openSmsId, playSound, smsInbox, smsInboxData]);
  useEffect(() => {
    if (!isAuthenticated) { alertChannelSinceRef.current = undefined; return; }
    if (feedIsSavedCopy) return;
    const realMessages = (channelMessages as ChannelMessage[]).filter((message) => message.id > 0);
    if (!realMessages.length) return;
    const maxId = Math.max(...realMessages.map((message) => message.id));
    const since = alertChannelSinceRef.current;
    alertChannelSinceRef.current = Math.max(since ?? 0, maxId);
    if (since === undefined || maxId <= since || !desktopAlertsOn) return;
    const identity = chatIdentity ?? { names: Array.from(effectiveMentionNames) };
    for (const { kind, message } of channelDesktopAlerts(realMessages, since, identity, mentionPattern).slice(-3)) {
      const parentId = message.threadParentId;
      if (kind === "lead") notifyDesktop({ title: "New lead", body: firstLine(message.body), tag: `cmd-lead-${message.id}`, onClick: () => focusCommandMessage(message.id) });
      else if (kind === "mention") notifyDesktop({ title: `${message.from} mentioned you`, body: firstLine(message.body), tag: `cmd-message-${message.id}`, onClick: () => parentId ? openThreadAt(parentId, message.id) : focusCommandMessage(message.id) });
      else if (parentId) notifyDesktop({ title: `${message.from} replied in a thread`, body: firstLine(message.body), tag: `cmd-message-${message.id}`, onClick: () => openThreadAt(parentId, message.id) });
    }
  }, [channelMessages, chatIdentity, desktopAlertsOn, effectiveMentionNames, feedIsSavedCopy, focusCommandMessage, isAuthenticated, mentionPattern, notifyDesktop, openThreadAt]);
  useEffect(() => {
    if (!directInboxData) return;
    const { next, alerts } = directMessageDesktopAlerts(alertDmSeenRef.current, directInboxData);
    alertDmSeenRef.current = next;
    if (!desktopAlertsOn) return;
    for (const person of alerts.slice(0, 3)) {
      notifyDesktop({ title: `Private message from ${person.name}`, body: firstLine(person.lastMessage?.body ?? ""), tag: `cmd-dm-${person.key}`, onClick: () => { setLeftRailTab("direct"); openDirectMessage(person.key); } });
    }
  }, [desktopAlertsOn, directInboxData, notifyDesktop, openDirectMessage]);
  useEffect(() => {
    if (!pendingSuperAlertsFetched) return;
    const seen = alertSuperSeenRef.current;
    alertSuperSeenRef.current = new Set([...Array.from(seen ?? []), ...pendingSuperAlerts.map((alert) => alert.id)]);
    if (!seen || !desktopAlertsOn) return;
    for (const alert of pendingSuperAlerts.filter((item) => !seen.has(item.id)).slice(0, 2)) {
      notifyDesktop({ title: `Super Alert from ${alert.senderName}`, body: firstLine(alert.messageBody), tag: `cmd-super-${alert.id}` });
    }
  }, [desktopAlertsOn, notifyDesktop, pendingSuperAlerts, pendingSuperAlertsFetched]);
  // A search result or pop-up inside a thread: bring that reply into view once the thread has loaded.
  useEffect(() => {
    if (threadFocusId === null || !threadDetail?.parent) return;
    const element = document.getElementById(`ccc-thread-entry-${threadFocusId}`);
    if (!element) return;
    element.scrollIntoView({ block: "center" });
    element.classList.add("ccc-live-flash");
    const timer = window.setTimeout(() => element.classList.remove("ccc-live-flash"), 2400);
    return () => window.clearTimeout(timer);
  }, [threadDetail, threadFocusId]);

  useEffect(() => {
    const stream = messageStreamRef.current;
    if (!stream) return;
    const nearBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 250;
    // Boards choose their own opening spot (useBoardOpenPosition below); the old Command Chat page is unchanged.
    const shouldScroll = scrollAfterSendRef.current || (layout !== "board" && !centerFeedInitialScrollDone.current) || nearBottom;
    if (!shouldScroll) return;
    const frame = requestAnimationFrame(() => {
      stream.scrollTop = stream.scrollHeight;
      centerFeedInitialScrollDone.current = true;
      centerFeedNearBottomRef.current = true;
      scrollAfterSendRef.current = false;
      setIncomingCommandMessage(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [latestTimelineTimestamp, pendingRootMessages.length]);
  // Boards open at the "New messages" line, else where you left off (this tab), else the newest card; held steady while loading.
  useBoardOpenPosition({
    enabled: layout === "board", boardKey, streamRef: messageStreamRef, nearBottomRef: centerFeedNearBottomRef,
    feedReady: !feedLoading, unreadAnchorId,
    onOpened: (spot) => { centerFeedInitialScrollDone.current = true; if (spot === "unread") setJumpUnreadOpen(false); },
  });

  useEffect(() => {
    setPendingOutgoingMessages((current) => {
      const persistedIds = new Set(pendingOutgoingMessages.filter((pending) => !pendingRootMessages.includes(pending)).map((pending) => pending.id));
      if (!persistedIds.size) return current;
      return current.filter((pending) => !persistedIds.has(pending.id));
    });
  }, [pendingOutgoingMessages, pendingRootMessages]);

  const submitThreadReply = () => {
    const parent = threadDetail?.parent;
    const media = threadMedia;
    if (!parent || (!threadDraft.trim() && !media.length) || sendThreadMessage.isPending) return;
    sendThreadMessage.mutate({
      channel,
      body: threadDraft.trim() || attachmentOnlyBody(media),
      mediaUrl: media.length ? JSON.stringify(media) : undefined,
      authorName: profile?.name || callerName,
      authorRole: "office",
      threadParentId: parent.id,
    }, {
      onSuccess: () => {
        setThreadDraft("");
        setThreadMedia([]);
        void utils.opsChat.getThreadReplies.invalidate({ parentId: parent.id });
        void utils.opsChat.listChannelMessages.invalidate({ channel });
      },
      onError: () => showNotice("Message could not be sent. Please try again."),
    });
  };

  const changeThreadTeammate = (name: string, action: "joined" | "left") => {
    const parent = threadDetail?.parent;
    if (!parent || threadTeammate.isPending) return;
    threadTeammate.mutate({ parentId: parent.id, name, action, authorName: profile?.name || callerName }, {
      onSuccess: () => { void utils.opsChat.getThreadReplies.invalidate({ parentId: parent.id }); void utils.opsChat.listChannelMessages.invalidate({ channel }); },
      onError: (error) => showNotice(error.message || `${name} could not be ${action === "joined" ? "added" : "removed"}. Please try again.`),
    });
  };

  const openIssueEngine = (issueId: number | null = null) => {
    setIssueEngineInitialId(issueId);
    setIssueEngineOpen(true);
  };

  const focusNextMention = () => {
    const [nextId, ...remainingIds] = unreadMentionIds;
    if (!nextId) return;
    scrollWithinList(messageStreamRef.current, document.getElementById(`ccc-command-message-${nextId}`), "center");
    if (remainingIds.length) {
      try { localStorage.setItem(mentionStorageKey, String(nextId)); } catch { /* browser storage is optional */ }
      setUnreadMentionIds(remainingIds);
      return;
    }
    const newestMessageId = visibleRootMessages.reduce((highestId, message) => Math.max(highestId, message.id), nextId);
    try { localStorage.setItem(mentionStorageKey, String(newestMessageId)); } catch { /* browser storage is optional */ }
    setUnreadMentionIds([]);
  };


  if (agentLoading) return <main className="ccc-app ccc-live-loading"><Loader2 className="animate-spin" /></main>;
  if (agentError && !agentMe) return <main className="ccc-app ccc-live-login"><div className="ccc-static-modal"><header><div><MessageSquare /><span><strong>MIB Command</strong><small>Unable to verify your session right now</small></span></div></header><p className="ccc-live-login-error">The connection to the account service was interrupted. Your session was not signed out.</p><footer><button type="button" onClick={() => void refetchAgent()}><RefreshCw />Try again</button></footer></div></main>;
  if (!agentMe) return <LoginGate onSuccess={() => void refetchAgent()} />;

  // Baseboard board (owner, 2026-12-18): the same header, conversation, side panel and pop-ups are shared by the full
  // Command chat page and the Baseboard #mib-command board, so both always work the same way.
  const headerMetrics = <div className="ccc-reference-header-metrics" aria-label="Live command workspace metrics"><button type="button" className={`ccc-header-metric-control ccc-header-metric-threads ${allThreadsOpen ? "active" : ""}`} aria-label="Open all unread command threads" onClick={() => setAllThreadsOpen(true)}><MessageSquare /><b>{unreadThreadCount}</b> Threads</button><span className="ccc-header-metric-bookings ccc-header-booking-hover" tabIndex={0} aria-label={`${todayBookingCount} bookings today`}><CalendarClock /><b>{todayBookingCount}</b> Booked{todayBookingDetails.length > 0 && <span className="ccc-header-booking-popover" role="tooltip"><strong>Today&apos;s bookings</strong>{todayBookingDetails.map((booking, index) => <span className="ccc-header-booking-row" key={`${booking.customerName ?? "customer"}-${index}`}><span><b>{booking.customerName?.trim() || "Customer"}</b><small>{booking.bookedByAgentName?.trim() ? `Booked by ${booking.bookedByAgentName.trim()}` : "Public booking"}</small></span><em>${(Number(booking.totalCents ?? 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</em></span>)}</span>}</span>{selectedAgentPerformanceId !== null && <span ref={agentPerformanceDropdownRef} className="ccc-header-metric-bookings ccc-header-booking-hover" tabIndex={0} aria-label={`${selectedAgentPerformanceName} performance`}>
  <BarChart3 /> <b>{selectedAgentPerformanceName}</b>{selectedAgentPerformanceId !== null && <span className="ccc-header-booking-popover" role="tooltip">
    <strong>{selectedAgentPerformanceName}</strong>
    <span className="ccc-agent-performance-ranges" role="group" aria-label="Performance date range">{(["today", "week", "month"] as const).map((option) => <button type="button" className={`ccc-agent-performance-range ${agentPerformanceRange === option ? "active" : ""}`} aria-pressed={agentPerformanceRange === option} key={option} aria-label={`Show ${option} performance`} onClick={() => setAgentPerformanceRange(option)}>{option === "today" ? "Today" : option === "week" ? "This week" : "This month"}</button>)}</span>
    {agentPerformanceLoading ? <span className="ccc-header-booking-row"><span><b>Loading metrics…</b></span></span> : selectedAgentPerformance ? <><span className="ccc-header-booking-row"><span><b>Bookings</b><small>{performanceDateLabel(selectedAgentPerformance.dateFrom)} – {performanceDateLabel(selectedAgentPerformance.dateTo)}</small></span><em>{selectedAgentPerformance.bookedCount}</em></span><span className="ccc-header-booking-row"><span><b>Conversion</b><small>Claimed leads</small></span><em>{selectedAgentPerformance.conversionRate}%</em></span><span className="ccc-header-booking-row"><span><b>Revenue</b><small>{selectedAgentPerformance.leadsClaimed} claimed leads</small></span><em>${selectedAgentPerformance.bookedRevenue.toLocaleString()}</em></span></> : <span className="ccc-header-booking-row"><span><b>No metrics available</b></span></span>}
  </span>}
</span>}<span className="ccc-header-metric-money"><CircleDollarSign /><b>${todayRevenue.toLocaleString()}</b> Today</span><button type="button" className="ccc-header-metric-control ccc-header-metric-issues" onClick={() => openIssueEngine()}><AlertTriangle /><b>{openIssues.length}</b> Issues</button><button type="button" className="ccc-header-metric-control ccc-header-metric-mentions" disabled={!metrics.mentions} aria-label="Open next unread mention" onClick={focusNextMention}><Bell /><b>{metrics.mentions}</b></button></div>;
  const headerTools = <><button type="button" className={`ccc-header-tool-button ${teamSearchOpen ? "is-on" : ""}`} aria-label="Search team chat" aria-expanded={teamSearchOpen} title="Search team chat" onClick={() => setTeamSearchOpen((open) => !open)}><Search /></button>{desktopAlerts.supported && <button type="button" className={`ccc-header-tool-button ${desktopAlerts.enabled ? "is-on" : ""}`} aria-pressed={desktopAlerts.enabled} aria-label={desktopAlerts.enabled ? "Turn desktop alerts off" : "Turn desktop alerts on"} title={desktopAlerts.enabled ? "Desktop alerts are on" : "Desktop alerts are off"} onClick={() => void desktopAlerts.toggle()}>{desktopAlerts.enabled ? <BellRing /> : <BellOff />}</button>}<a className="ccc-header-call-link" href="/admin/ai-calls" aria-label="Open AI Calls" title="Open AI Calls"><PhoneCall /></a><TeamAvailabilityButton /></>;
  // Baseboard board top bar (owner, 2026-12-18: one search; command bar, owner-approved 2026-12-22): the top bar's one
  // search has a "Search board messages" row that opens this board's message search with the typed words.
  const searchBoardMessages = (words: string) => { setTeamSearchWords(words); setTeamSearchOpen(true); };
  // Command Chat on the board (owner-approved demo, 2026-12-19): Maya first, in the same tile as the team, with a small spark
  // where staff have their presence dot, and a thin line before the team.
  const presenceFaces = <div className="ccc-presence ccc-live-header-presence" aria-label="Active command participants">{commandAiTeam.map((member) => { const onCall = commandTypers.calls?.find((call) => call.teammate === member.name); const working = onCall ? "on a call" : workingLabel(member.name, commandTypers.agents, commandTypers.doing); return <span className={`ccc-live-presence-agent bb-ai-face${working ? " is-working" : ""}${onCall ? " is-on-call" : ""}`} key={`ai-${member.name}`} title={working ? `${member.name} · ${working}` : `${member.name} · ${member.role}`} style={{ "--bb-agent-c": agentColor(member.name) } as CSSProperties}>{onCall ? <span className="bb-face-doing is-on-call" role="status"><LiveCallFaceLabel call={onCall} /></span> : working && <span className="bb-face-doing" role="status">{working}</span>}<button type="button" className="ccc-live-presence-trigger" aria-label={`Ask ${member.name}`} onClick={() => setAiMentionRequest({ name: member.name, at: Date.now() })}><img src={member.photo} alt={member.name} className="ccc-presence-portrait" /></button><i className="bb-ai-face-spark" aria-hidden="true"><AiSpark /></i></span>; })}{commandAiTeam.length > 0 && <span className="bb-ai-face-divider" aria-hidden="true" />}{headerAgentPresence.map((agent, index) => <span className={`ccc-live-presence-agent ccc-live-presence-${agent.presence}`} key={agent.id} title={`${agent.name} — ${agent.presence === "on-call" ? "on a call" : agent.presence}`} style={{ zIndex: headerAgentPresence.length - index }}><button type="button" className="ccc-live-presence-trigger" aria-label={`View ${agent.name} performance`} aria-expanded={selectedAgentPerformanceId === agent.id} onClick={() => setSelectedAgentPerformanceId((current) => current === agent.id ? null : agent.id)}><Avatar name={agent.name} photoUrl={agent.photoUrl} className="ccc-presence-portrait" /></button><i aria-hidden="true" /></span>)}</div>;
  const conversationTop = <>
              {teamSearchOpen && <TeamChatSearchPanel key={teamSearchWords} startWords={teamSearchWords} onClose={() => { setTeamSearchOpen(false); setTeamSearchWords(""); }} onOpenResult={openSearchResult} board={roomChannel as BoardRoomChannel | null} {...(layout === "board" ? { title: "Search", subtitle: "Find a message" } : {})} />}
              {commandPins.length > 0 ? <PinsBar pins={commandPins as ChatPin[]} removingId={removeCommandPin.isPending ? removeCommandPin.variables?.pinId ?? null : null} onJump={focusCommandMessage} onRemove={(pinId) => removeCommandPin.mutate({ pinId })} /> : activePin && <div className="ccc-pin"><Pin /><div><strong>Pinned by {activePin.authorName}</strong><span>{activePin.body}</span></div><button type="button" aria-label="Remove pinned note" disabled={dismissPin.isPending} onClick={() => dismissPin.mutate({ channel })}><X /></button></div>}
            </>;
  const conversationStream = <>
              {jumpUnreadOpen && unreadSinceCount > 0 && <JumpToUnread count={unreadSinceCount} onJump={jumpToUnread} onDismiss={() => setJumpUnreadOpen(false)} label={layout === "board" ? awayLabel(unreadSinceCount) : undefined} />}
              <div className="ccc-message-stream" ref={messageStreamRef} onScroll={trackCommandFeedScroll}>
                {layout === "board" && threadId !== null && <style>{`.bb-root .bb-board #ccc-command-message-${threadId} { border-radius: 14px; background: #eef4f0; box-shadow: inset 3px 0 0 #315a49; }`}</style>}<CurrentBoard.Provider value={roomChannel}><CardSendBoard view={cardSends}><FollowThroughCards.Provider value={followThroughCards}><BoardConversationOpener.Provider value={boardKey ? openSmsByPhone : null}><CoveredConfirmations.Provider value={coveredConfirmationIds}><ConfirmationReplies.Provider value={confirmationThreads.replies}><CommandTimelineFeed messagesLoading={feedLoading || boardChatStillComing}renderRoute={boardKey ? renderRoute : undefined} renderLeadMoment={boardKey ? renderLeadMoment : undefined} unreadAnchorId={unreadAnchorId} seenBy={commandSeenBy} timeline={drawnTimeline} callerName={callerName} photoMap={photoMap} voiceCallIdentityByVapiId={voiceCallIdentityByVapiId} voiceCallEvidenceByVapiId={voiceCallEvidenceByVapiId} mentionPattern={displayPattern} dayDividers={Boolean(boardKey)} loadingCards={Boolean(boardKey)} superAlertMessageIdSet={superAlertMessageIdSet} reactionsByMessage={reactionsByMessage} teamSmsConversations={teamSmsConversations} onOpenPhoto={setLightboxUrl} onOpenThread={setThreadId} onReply={startQuotedReply} onReaction={handleReaction} onOpenSmsConversation={(conversation) => { setSelectedLeadCardPhone(null); setSelectedLeadCardDraft(null); setSelectedLeadCardSnapshot(null); setSelectedSmsConversation(conversation); }} /></ConfirmationReplies.Provider></CoveredConfirmations.Provider></BoardConversationOpener.Provider></FollowThroughCards.Provider></CardSendBoard></CurrentBoard.Provider>
              </div>
              {layout === "board" && <BoardScrollPill streamRef={messageStreamRef} />}
              {layout === "board" && boardNewBelow > 0 && <button type="button" className="ccc-live-new-command-message bb-board-new-below" onClick={showBoardNewBelow}><ChevronDown />{boardNewBelow === 1 ? "1 new message" : `${boardNewBelow} new messages`}</button>}
              {layout !== "board" && incomingCommandMessage && <button type="button" className="ccc-live-new-command-message" onClick={dismissIncomingCommandMessage}><ChevronDown />New message from {incomingCommandMessage.from}</button>}
              <LiveCallDock calls={commandTypers.calls ?? []} photoFor={(name) => photoMap[name] ?? teammatePhoto(name)} />
              <TypingLine typers={commandTypers.names} agents={commandTypers.agents} doing={commandTypers.doing} photoFor={(name) => photoMap[name] ?? teammatePhoto(name)} />
            </>;
  const quickActions = <div className="ccc-quick-actions"><AwayStatusControl status={(agentMe?.awayStatus ?? null) as AwayStatus} pending={setAwayStatusMutation.isPending} onSetStatus={setAwayStatus} /><button type="button" onClick={() => setShowNewMessage(true)}><Plus />Start new SMS</button><button type="button" onClick={() => setModal("issue")}><AlertTriangle />Open issue</button><button type="button" onClick={() => setModal("reminder")}><CalendarClock />Set reminder</button><button type="button" onClick={() => setModal("pin")}><Pin />Pin a note</button><button type="button" onClick={() => setModal("booking")}><Sparkles />Announce booking</button><button type="button" onClick={() => showNotice("Use the dedicated SMS workspace for customer broadcasts.")}><Megaphone />Broadcast</button></div>;
  const commandComposer = (
              <CommandComposer
                channelKey={roomChannel ?? "command"}
                {...(roomChannel ? { placeholder: roomPlaceholder(boardLabel(roomChannel)) } : {})}
                authorName={profile?.name || callerName}
                mentionNames={mentionNames}
                aiTeam={commandAiTeam}
                mentionRequest={aiMentionRequest}
                photoMap={photoMap}
                replyTarget={replyTarget}
                onClearReplyTarget={clearQuotedReply}
                onOptimisticMessage={addPendingOutgoingMessage}
                onOutgoingFailure={restoreFailedOutgoingMessage}
                onNotice={showNotice}
              />
  );
  const sidePanel = dmOpenKey ? <DirectMessagePanel withKey={dmOpenKey} person={dmOpenPerson} presence={dmOpenPerson ? presenceByAgentId.get(dmOpenPerson.agentId) ?? "offline" : "offline"} lastSeenAt={dmOpenPerson ? headerAgentPresence.find((agent) => agent.id === dmOpenPerson.agentId)?.lastSeenAt ?? null : null} myPhotoUrl={profile?.photoUrl ?? null} focusMessageId={dmFocusId} mediaDisplayUrl={commandAttachmentUrl} onClose={closeDirectMessage} onOpenPhoto={setLightboxUrl} onNotice={showNotice} /> : threadId !== null ? <ThreadPanel thread={threadShown} loadingReplies={!threadDetail} doneInfo={threadShown?.parent ? followThroughCards.get(threadShown.parent.id) ?? null : null} callerName={callerName} draft={threadDraft} pending={sendThreadMessage.isPending} photoMap={photoMap} onDraft={setThreadDraft} onSend={submitThreadReply} onClose={() => { setThreadId(null); setThreadDraft(""); }}
    {...(layout === "board" ? { boardName: roomChannel ? boardLabel(roomChannel) : "Command Chat", aiTeam: threadAiTeam(commandAiTeam), onTeammate: changeThreadTeammate } : {})} /> : null;
  const overlays = <>
      {selectedSmsConversation && <SmsConversationDrawer conversation={selectedSmsConversation} conversations={smsInbox} callerName={callerName} callerPhotoUrl={profile?.photoUrl ?? null} photoMap={smsPhotoMap} businessDate={todayDateStr} leadCardPhone={selectedLeadCardPhone} leadDraft={selectedLeadCardDraft} leadCardSnapshot={selectedLeadCardSnapshot} lead={selectedConversationLead} onNotice={showNotice} onOpenLeadDetails={setSelectedLeadDetail} onSessionResolved={(sessionId) => { setSelectedLeadCardPhone(null); setSelectedLeadCardDraft(null); setSelectedLeadCardSnapshot(null); setSelectedSmsConversation((current) => current ? { ...current, id: sessionId } : current); }} onClose={() => { setSelectedSmsConversation(null); setSelectedLeadCardPhone(null); setSelectedLeadCardDraft(null); setSelectedLeadCardSnapshot(null); setSelectedLeadDetail(null); }} />}
      {selectedLeadDetail && <LeadDetailPanel lead={selectedLeadDetail} onClose={() => setSelectedLeadDetail(null)} onClaim={claimLeadFromQueue} onUnclaim={unclaimLeadFromQueue} claimPending={claimCommandLead.isPending || unclaimCommandLead.isPending} bookingPending={markLeadBookedMutation.isPending || unbookLeadMutation.isPending} onMarkBooked={requestLeadBooked} onUnbook={unbookLeadFromQueue} onOpenSms={openSmsDrawerFromLead} onTestBridge={testBridgeFromQueue} bridgePending={testBridgeMutation.isPending} onCopyPhone={(phone) => { void navigator.clipboard?.writeText(phone); }} />}
      {/* Board email panel (owner-approved 2026-12-21): the new boards open the email in the Emails page's right-side panel. */}
      {selectedEmailThreadId && layout === "board" ? <BoardEmailPanel threadId={selectedEmailThreadId} onClose={closeEmailThread} /> : null}
      {selectedEmailThreadId && layout !== "board" ? <ExactEmailWorkspaceOverlay threadId={selectedEmailThreadId} onClose={() => setSelectedEmailThreadId(null)} /> : null}
      <AllThreadsPanel className={layout === "board" ? "bb-board-threads" : undefined} open={allThreadsOpen} onClose={() => setAllThreadsOpen(false)} onOpenThread={(parentId) => { setAllThreadsOpen(false); setThreadId(parentId); }} />
      {lightbox && <PhotoLightbox urls={lightbox.urls} index={lightbox.index} onIndex={(index) => setLightbox((current) => current ? { ...current, index } : current)} onClose={() => setLightbox(null)} />}
      {activeSuperAlert && <SuperAlertOverlay alert={activeSuperAlert} pending={acknowledgeSuperAlert.isPending} onReply={() => { acknowledgeSuperAlert.mutate({ alertId: activeSuperAlert.id }); setThreadId(activeSuperAlert.messageId); }} />}
      {leadBookingDraft && <LeadBookingAmountModal lead={leadBookingDraft.lead} amount={leadBookingDraft.amount} error={leadBookingDraft.error} pending={markLeadBookedMutation.isPending} onAmount={(amount) => setLeadBookingDraft((current) => current ? { ...current, amount, error: "" } : current)} onClose={() => setLeadBookingDraft(null)} onSubmit={() => { void confirmLeadBooked(); }} />}
      {modal && <ActionModal kind={modal} onClose={() => setModal(null)} issueTitle={issueTitle} issueNotes={issueNotes} issueType={issueType} reminderBody={reminderBody} reminderMinutes={reminderMinutes} pinBody={pinBody} bookingPerson={bookingPerson} bookingAmount={bookingAmount} onIssueTitle={setIssueTitle} onIssueNotes={setIssueNotes} onIssueType={setIssueType} onReminderBody={setReminderBody} onReminderMinutes={setReminderMinutes} onPinBody={setPinBody} onBookingPerson={setBookingPerson} onBookingAmount={setBookingAmount} pending={createIssue.isPending || setReminder.isPending || pinNote.isPending || addCommandPin.isPending || announceBooking.isPending} onSubmit={() => {
        if (modal === "issue") createIssue.mutate({ title: issueTitle.trim(), issueType, severity: "medium", notes: issueNotes.trim() || undefined, createdByName: profile?.name || callerName });
        if (modal === "reminder") setReminder.mutate({ channel, body: reminderBody.trim(), authorName: profile?.name || callerName, triggerAt: Date.now() + reminderMinutes * 60_000 });
        if (modal === "pin") addCommandPin.mutate({ body: pinBody.trim() }, { onSuccess: () => { setModal(null); setPinBody(""); } });
        if (modal === "booking") announceBooking.mutate({ channel: "command", personName: bookingPerson.trim(), bookedAmount: Number(bookingAmount.trim()), authorName: profile?.name || callerName });
      }} />}
      <IssueEngineOverlay open={issueEngineOpen} onClose={() => { setIssueEngineOpen(false); setIssueEngineInitialId(null); }} callerName={callerName} agentPhotoMap={photoMap} agentList={agents.agents.map((agent) => ({ id: agent.id, name: agent.name, photoUrl: agent.photoUrl ?? null }))} initialIssueId={issueEngineInitialId} />
      {!conversationDrawerOpen && madisonOpen && (
        <div
          style={{
            position: "fixed",
            bottom: 80,
            right: 16,
            width: 380,
            height: "calc(100vh - 100px)",
            zIndex: 9999,
            borderRadius: 20,
            overflow: "hidden",
            display: "flex",
            flexDirection: "column",
            boxShadow: "0 8px 40px rgba(116,71,245,0.22), 0 2px 12px rgba(0,0,0,0.12)",
            border: "1px solid #e0d7ff",
            background: "#17191f",
          }}
        >
          <AiConcierge
            agentPhotoUrl={profile?.photoUrl ?? undefined}
            onClose={() => setMadisonOpen(false)}
            compact
            dark
          />
        </div>
      )}
      {notice && <div className="ccc-notice" role="status"><CircleDot />{notice}</div>}
      {showNewMessage && <LiveNewMessageModal close={() => setShowNewMessage(false)} refresh={() => { void utils.commandCenter.listCommandChatInbox.invalidate(); }} />}
    </>;
  if (layout === "board") return <BoardPeople.Provider value={boardPeople}><CommandBoardLayout callerId={String(agentMe.id)} openTask={openSmsDrawerFromTask} openPipelineLead={openPipelineLead} chatIdentity={chatIdentity} showNotice={showNotice} chatExtras={chatExtras}
    headerMetrics={headerMetrics} onSearchMessages={searchBoardMessages} presenceFaces={presenceFaces} faceCount={commandAiTeam.length} working={commandTypers} onAskTeammate={(name) => setAiMentionRequest({ name, at: Date.now() })} people={headerAgentPresence}
    conversationTop={conversationTop} conversationStream={conversationStream} quickActions={quickActions} commandComposer={commandComposer} sidePanel={sidePanel} overlays={overlays}
    unreadCount={jumpUnreadOpen ? unreadSinceCount : 0} onJumpToUnread={jumpToUnread} boardKey={boardKey ?? COMMAND_BOARD_KEY} teamPhones={teamPhones}
    texts={{ conversations: smsInbox, onOpen: openSmsFromBoardTexts, portraitFor: customerPortraitFor, newTexts: { unreadIds: smsUnreadIds, arrivals: smsArrivals } }} /></BoardPeople.Provider>;

  return (
    <LeadPipelineOpener.Provider value={openPipelineLead}>
    <ClaudeCustomerTasksProvider callerId={String(agentMe.id)} onOpenConversation={openSmsDrawerFromTask}>
    <CommandChatSlackProvider identity={chatIdentity} onNotice={showNotice}>
    <CommandChatExtrasProvider value={chatExtras}>
    <main className="ccc-app ccc-widget-app ccc-live" aria-label="MIB Command workspace">
      {/* Switch to new site (owner-approved 2026-12-21): Command Chat page only, never on the new site's board. */}
      <NewSiteSwitchPopup />
      <section className="ccc-workspace">
        <div className="ccc-command-grid">
          <aside className="ccc-command-panel ccc-left-panel">
            <div className="ccc-left-section ccc-conversations-section ccc-live-left-rail">
              <header className="ccc-live-sms-header">
                <div className="ccc-live-sms-title"><span><strong>{leftRailTab === "direct" ? "Direct" : leftRailTab === "email" ? "Email" : "SMS"}</strong><b>{leftRailTab === "direct" ? directInbox.length : leftRailTab === "email" ? emailInbox.length : smsInbox.length}</b></span>{leftRailTab !== "direct" && <a href={leftRailTab === "email" ? "/admin/emails" : "/admin/sms"} aria-label={leftRailTab === "email" ? "Open Email workspace" : "Open SMS workspace to compose a new message"}><SquarePen /></a>}</div>
                <div className="ccc-live-sms-filter-tabs" role="tablist" aria-label="Command Chat conversation views">
                  <button type="button" className={leftRailTab === "sms" ? "active" : ""} aria-selected={leftRailTab === "sms"} aria-label={smsUnreadCount ? `SMS, ${smsUnreadCount} new` : "SMS"} onClick={() => { setLeftRailTab("sms"); setSelectedEmailThreadId(null); }}>SMS{smsUnreadCount > 0 && <span className="ccc-live-tab-badge">{smsUnreadCount > 99 ? "99+" : smsUnreadCount}</span>}</button><button type="button" className={leftRailTab === "email" ? "active" : ""} aria-selected={leftRailTab === "email"} onClick={() => { setLeftRailTab("email"); setSelectedSmsConversation(null); }}>Email</button><button type="button" className={leftRailTab === "direct" ? "active" : ""} aria-selected={leftRailTab === "direct"} aria-label={directUnreadTotal ? `Direct messages, ${directUnreadTotal} unread` : "Direct messages"} onClick={() => setLeftRailTab("direct")}>Direct{directUnreadTotal > 0 && <span className="ccc-live-tab-badge">{directUnreadTotal > 99 ? "99+" : directUnreadTotal}</span>}</button>
                </div>
                <div className="ccc-live-sms-search"><label><Search /><input value={smsSearch} onChange={(event) => setSmsSearch(event.target.value)} placeholder={leftRailTab === "direct" ? "Search staff..." : leftRailTab === "email" ? "Search email threads..." : "Search conversations..."} aria-label={leftRailTab === "direct" ? "Search staff for private messages" : leftRailTab === "email" ? "Search email threads" : "Search SMS conversations"} /></label><button type="button" aria-label="Conversation filter options"><SlidersHorizontal /></button></div>
              </header>
              <div className="ccc-live-left-rail-content">
                {leftRailTab === "direct" ? <DirectMessageList people={directInbox} filter={smsSearch} loading={directInboxLoading || !backgroundReady} failed={directInboxFailed} activeKey={dmOpenKey} presenceByAgentId={presenceByAgentId} onOpen={(person) => openDirectMessage(person.key)} /> : leftRailTab === "email" ? <div className="ccc-conversation-list ccc-inbox-list ccc-live-sms-list" aria-label="Email conversations">
                  {visibleEmailInbox.map((thread) => <EmailInboxRow thread={thread} key={thread.threadId} onOpen={() => setSelectedEmailThreadId(thread.threadId)} />)}
                  {!visibleEmailInbox.length && <p className="ccc-live-card-empty">{emailInboxLoading ? "Loading email conversations…" : smsSearch ? "No email threads match your search." : "No active email conversations."}</p>}
                </div> : <div className="ccc-conversation-list ccc-inbox-list ccc-live-sms-list" aria-label="Text message conversations">
                  {visibleSmsInbox.map((conversation) => <SmsInboxRow conversation={conversation} key={conversation.id} onOpen={() => { setSelectedLeadCardPhone(null); setSelectedLeadCardDraft(null); setSelectedLeadCardSnapshot(null); setSelectedSmsConversation(conversation); }} />)}
                  {!visibleSmsInbox.length && <p className="ccc-live-card-empty">{smsInboxLoading ? "Loading text conversations…" : smsSearch ? "No conversations match your search." : "No active text conversations."}</p>}
                </div>}
              </div>
            </div>
          </aside>

          <section className="ccc-command-panel ccc-center-panel">
            <div className="ccc-reference-chat-header"><div className="ccc-reference-chat-top"><div className="ccc-reference-chat-identity"><span className="ccc-command-glyph"><MessageSquare /></span><div className="ccc-reference-command-info"><strong>{CHANNELS.find((item) => item.key === channel)?.label || "MIB Command"}</strong>{headerMetrics}</div></div><NewSiteSwitchButton /><div className="ccc-reference-chat-actions">{headerTools}{presenceFaces}</div></div></div>
            <>
              {conversationTop}
              <div className="ccc-day-divider"><span>Live channel · {dateLabel(Date.now())}</span></div>
              {conversationStream}
              {quickActions}
              {commandComposer}
            </>
          </section>

          <aside className={`ccc-command-panel ccc-right-panel ${threadId !== null ? "ccc-right-panel-thread-open" : ""} ${dmOpenKey ? "ccc-right-panel-thread-open ccc-right-panel-dm-open" : ""}`}>
            {sidePanel ?? <>
              <div className="ccc-lead-context-topline"><div className="cct-panel-tabs" role="group" aria-label="Right panel views"><button type="button" aria-pressed={rightPanelTab === "leads"} aria-controls="ccc-leads-panel" onClick={() => setRightPanelTab("leads")}>Leads{followUpNowCount > 0 && <span className="ccc-lead-tab-count" aria-label={`${followUpNowCount} follow-ups need you now`}>{followUpNowCount}</span>}</button><button type="button" aria-pressed={rightPanelTab === "tasks"} aria-controls="ccc-tasks-panel" onClick={() => setRightPanelTab("tasks")}>Tasks</button></div><div><ServiceAlertPanel alerts={serviceAlerts} /><a href="/admin/leads">Open CRM <ChevronRight /></a></div></div>
              <div id="ccc-leads-panel" className="cct-panel-content" hidden={rightPanelTab !== "leads"}><LeadQueue title="All leads" description={leadBoard ? "Newest first · Follow-ups: replies, missed calls and calls due" : "Quote forms and Thumbtack · newest first"} leads={leadQueueLeads} smsInbox={smsInbox} board={leadBoard} onFollowUpSaved={() => { void utils.leadBoard.board.invalidate(); void utils.opsChat.getLeadSessionStatuses.invalidate(); }} onNotice={showNotice} notesEnabled={isAuthenticated && rightPanelTab === "leads"} claimPending={claimCommandLead.isPending || unclaimCommandLead.isPending} bookingPending={markLeadBookedMutation.isPending || unbookLeadMutation.isPending} callPending={callLeadMutation.isPending} bridgePending={testBridgeMutation.isPending} onClaim={claimLeadFromQueue} onUnclaim={unclaimLeadFromQueue} onCall={callLeadFromQueue} onTestBridge={testBridgeFromQueue} onMarkBooked={requestLeadBooked} onUnbook={unbookLeadFromQueue} onOpenSms={openSmsDrawerFromLead} /></div>
              <div id="ccc-tasks-panel" className="cct-panel-content" hidden={rightPanelTab !== "tasks"}><ClaudeCustomerTasksQueue /></div>
            </>}
          </aside>
        </div>
      </section>
      {overlays}
      {/* Calls between office staff (owner-approved 2026-12-25). The boards get this from the Baseboard shell. */}
      <StaffCallLayer />
      {/* Mention cards and the mention / super-alert sounds (owner-approved 2026-12-26). The boards get these from the Baseboard shell. */}
      <MentionAlertLayer />
    </main>
    </CommandChatExtrasProvider>
    </CommandChatSlackProvider>
    </ClaudeCustomerTasksProvider>
    </LeadPipelineOpener.Provider>
  );
}

function LiveNewMessageModal({ close, refresh }: { close: () => void; refresh: () => void }) {
  const [tab, setTab] = useState<"customer" | "lead">("customer");
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [leadDetails, setLeadDetails] = useState("");
  const [leadDraft, setLeadDraft] = useState("");
  const [leadPhone, setLeadPhone] = useState("");
  const [leadName, setLeadName] = useState("");
  const [stage, setStage] = useState<"paste" | "review">("paste");
  const sendWorkspaceMessage = trpc.leads.sendWorkspaceMessage.useMutation({ onSuccess: () => { refresh(); close(); } });
  const generateFirstMessage = trpc.tools.generateFirstMessage.useMutation({
    onSuccess: result => { setLeadDraft(result.message ?? ""); setStage("review"); },
  });
  const sendCustomer = () => {
    if (!phone.trim() || !message.trim()) return;
    sendWorkspaceMessage.mutate({ phone: phone.trim(), message: message.trim(), name: name.trim() || undefined });
  };
  const analyseLead = () => {
    if (!leadDetails.trim()) return;
    generateFirstMessage.mutate({ bookingDetails: leadDetails.trim() });
  };
  const sendLead = () => {
    if (!leadPhone.trim() || !leadDraft.trim()) return;
    sendWorkspaceMessage.mutate({ phone: leadPhone.trim(), message: leadDraft.trim(), name: leadName.trim() || undefined });
  };
  return (
    <div className="cic-modal-backdrop" role="dialog" aria-modal="true" aria-label="New message">
      <section className="cic-modal cic-live-new-message">
        <header><span><MessageCircle />New Message</span><button type="button" onClick={close} aria-label="Close"><X /></button></header>
        <nav><button type="button" className={tab === "customer" ? "is-active" : ""} onClick={() => setTab("customer")}>Customer</button><button type="button" className={tab === "lead" ? "is-active" : ""} onClick={() => setTab("lead")}>Lead</button></nav>
        {tab === "customer" ? <>
          <label>Customer phone<input value={phone} onChange={event => setPhone(event.target.value)} placeholder="(202) 555-0000" /></label>
          <label>Customer name<input value={name} onChange={event => setName(event.target.value)} placeholder="Customer name" /></label>
          <label>Message<textarea value={message} onChange={event => setMessage(event.target.value)} placeholder="Write a message…" /></label>
          <footer><button type="button" onClick={close}>Cancel</button><button className="cic-send" type="button" onClick={sendCustomer} disabled={sendWorkspaceMessage.isPending || !phone.trim() || !message.trim()}>{sendWorkspaceMessage.isPending ? "Sending…" : "Send"}<Send size={13} /></button></footer>
        </> : stage === "paste" ? <>
          <label>Paste lead details<textarea value={leadDetails} onChange={event => setLeadDetails(event.target.value)} placeholder="Paste the lead exactly as received. Madison will extract the details and prepare the first message." /></label>
          <footer><button type="button" onClick={close}>Cancel</button><button className="cic-send" type="button" onClick={analyseLead} disabled={generateFirstMessage.isPending || !leadDetails.trim()}>{generateFirstMessage.isPending ? "Analyzing…" : "Analyze lead"}<Sparkles size={13} /></button></footer>
        </> : <>
          <label>Customer phone<input value={leadPhone} onChange={event => setLeadPhone(event.target.value)} placeholder="(202) 555-0000" /></label>
          <label>Customer name<input value={leadName} onChange={event => setLeadName(event.target.value)} placeholder="Customer name" /></label>
          <label>First message<textarea value={leadDraft} onChange={event => setLeadDraft(event.target.value)} placeholder="Write a message…" /></label>
          <footer><button type="button" onClick={() => setStage("paste")}>Back</button><button className="cic-send" type="button" onClick={sendLead} disabled={sendWorkspaceMessage.isPending || !leadPhone.trim() || !leadDraft.trim()}>{sendWorkspaceMessage.isPending ? "Sending…" : "Send & create"}<Send size={13} /></button></footer>
        </>}
      </section>
    </div>
  );
}

function SuperAlertOverlay({ alert, pending, onReply }: { alert: { id: number; messageId: number; senderName: string; messageBody: string }; pending: boolean; onReply: () => void }) {
  return <div className="ccc-live-super-alert" role="alertdialog" aria-modal="true" aria-label={`Super Alert from ${alert.senderName}`}><section><header><Zap /><span><strong>Super Alert</strong><small>From {alert.senderName}</small></span></header><p>{alert.messageBody}</p><small>You were tagged twice. Reply in the linked Command Chat thread to acknowledge it.</small><button type="button" disabled={pending} onClick={onReply}>{pending ? <Loader2 className="animate-spin" /> : <MessageSquare />}Reply in thread</button></section></div>;
}

function PhotoLightbox({ urls, index, onIndex, onClose }: { urls: string[]; index: number; onIndex: (index: number) => void; onClose: () => void }) {
  const url = urls[index] ?? urls[0];
  const many = urls.length > 1;
  const step = (by: number) => onIndex((index + by + urls.length) % urls.length);
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  return <div className="ccc-live-photo-lightbox" onMouseDown={onClose} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } else if (many && event.key === "ArrowLeft") step(-1); else if (many && event.key === "ArrowRight") step(1); }} role="dialog" aria-modal="true" aria-label="Command attachment preview" tabIndex={-1} ref={(element) => element?.focus()}><button type="button" aria-label="Close photo" onMouseDown={stop} onClick={onClose}><X /></button>{many && <button type="button" className="ccc-live-photo-prev" aria-label="Previous photo" onMouseDown={stop} onClick={() => step(-1)}><ChevronLeft /></button>}<img src={commandAttachmentUrl(url)} alt="Full-size command attachment" onMouseDown={stop} />{many && <button type="button" className="ccc-live-photo-next" aria-label="Next photo" onMouseDown={stop} onClick={() => step(1)}><ChevronRight /></button>}{many && <span className="ccc-live-photo-count">{index + 1} of {urls.length}</span>}</div>;
}

function LiveMessage({ message, callerName, photoUrl, photoMap, grouped = false, voiceCallIdentityByVapiId, voiceCallEvidenceByVapiId, mentionPattern, superAlert, reactions, onOpenPhoto, onThread, onReply, onReaction }: { message: ChannelMessage; callerName: string; photoUrl: string | null; photoMap: Record<string, string | null>; grouped?: boolean; voiceCallIdentityByVapiId: Map<string, VoiceCallerIdentity>; voiceCallEvidenceByVapiId: Map<string, VoiceCallEvidence>; mentionPattern: RegExp | null; superAlert: boolean; reactions: Record<string, { count: number; names: string[] }>; onOpenPhoto: (url: string, group?: string[]) => void; onThread: () => void; onReply: () => void; onReaction: (emoji: string) => void }) {
  const [editing, setEditing] = useState(false);
  const { pinnedMessageIds } = useCommandChatExtras();
  // Baseboard board (owner, 2026-12-18): automated cards arrive as messages from an AI employee (display only).
  const boardLook = Boolean(useTaskPopupLook()["data-cct-look"]);
  // On a board, an agent who isn't on its team never posts there: the board's lead does (owner-approved 2026-12-21).
  const hereBoard = useContext(CurrentBoard);
  // Done cards (owner-approved 2026-12-23): a teammate's finished follow-up joins the bottom of the card.
  const followThrough = useContext(FollowThroughCards)?.get(message.id) ?? null;
  const followDone = followThrough && ["handled", "checked", "needs_you"].includes(followThrough.state) ? followThrough : null;
  const poster = (usual: { name: string; photo: string | null }) => boardPoster(hereBoard, usual);
  const mine = message.from === callerName;
  const team = message.role === "agent" && !mine;
  const system = message.role === "system";
  // Every post by an AI agent shows their picture (owner, 2026-12-19; .claude/skills/agent-posts).
  photoUrl = aiPostPhoto(message) ?? photoUrl;
  const media = mediaUrls(message.mediaUrl);
  const photos = media.filter((url) => !isChatFileUrl(url));
  const files = media.filter(isChatFileUrl);
  const confirmationReply = confirmationReplyFromMessage(message);
  const callHandoff = callHandoffFromMessage(message);
  let bookedByAgentName: string | null = null;
  if (message.quickAction === "announce_booking") {
    try {
      const metadata = JSON.parse(message.metadata ?? "{}") as { bookedByAgentName?: unknown };
      if (typeof metadata.bookedByAgentName === "string" && metadata.bookedByAgentName.trim()) {
        bookedByAgentName = metadata.bookedByAgentName.trim();
      }
    } catch { /* preserve the generic message for legacy rows */ }
  }
  const voiceCaller = callHandoff?.vapiCallId ? voiceCallIdentityByVapiId.get(callHandoff.vapiCallId) : null;
  const voiceEvidence = callHandoff?.vapiCallId ? voiceCallEvidenceByVapiId.get(callHandoff.vapiCallId) : null;
  const resolvedCallHandoff = callHandoff ? {
    ...callHandoff,
    callerName: voiceCaller?.callerName || callHandoff.callerName,
    callerPhone: voiceCaller?.callerPhone || callHandoff.callerPhone,
  } : null;
  // Maya in Command Chat (owner-approved 2026-12-19): when her AI could not answer, a small note says so.
  if (message.quickAction === MAYA_FAILED_ACTION) return <div id={`ccc-command-message-${message.id}`} className="ccc-message ccc-message-system bb-maya-failed"><span><Activity />{message.body}<time>{formatTime(message.ts)}</time></span></div>;
  // Agent cards and alerts get the same reactions, replies and hover buttons as everyone's messages, so anyone can open a
  // thread on them and bring a teammate in (owner-approved 2026-12-23). The follow-through line already opens the thread.
  const cardReactions = Object.entries(reactions);
  const cardChat = <>
    {cardReactions.length > 0 && <div className="ccc-live-reaction-strip">{cardReactions.map(([emoji, value]) => <button type="button" key={emoji} className={value.names.includes(callerName) ? "is-mine" : undefined} onClick={() => onReaction(emoji)} title={value.names.join(", ")}>{emoji} {value.count}</button>)}</div>}
    {/* Owner, 2026-12-27: every card with replies shows the faces and "N replies" under it, agent working or not. */}
    {message.replyCount > 0 && <ThreadSummaryButton count={message.replyCount} lastReplyAt={message.lastReplyAt} authors={message.replyAuthors ?? []} photoMap={photoMap} onOpen={onThread} />}
    <div className="ccc-live-message-tools ccc-live-hover-tools bb-delivered-tools" role="toolbar" aria-label="Message actions"><button type="button" onClick={() => onReaction("👍")}>👍</button><ReactionPicker onPick={onReaction} /><button type="button" className="ccc-live-quote-reply-action" onClick={onReply} aria-label="Reply" title="Reply with a quote"><Reply /></button><button type="button" className="ccc-live-thread-action" onClick={onThread} aria-label="Thread" title="Reply in thread"><MessageSquareText /></button><PinMessageButton messageId={message.id} /></div>
  </>;
  if (boardLook && message.quickAction !== CLAUDE_CUSTOMER_TASK_ACTION) {
    const at = feedTime(message.ts);
    // Finished cards fold into one green line (owner-approved 2026-12-23, @/baseboard/CardFold). Cards LeadFlow closed by itself
    // do too (owner, 2026-12-29), also when a teammate had left them for a person; a teammate's own finish stays theirs.
    const byLeadFlow = followDone && followDone.state !== "needs_you" ? null : leadflowClosed(message.metadata, message.ts);
    // The message stays; under it the green line, and the card opens below the line (owner, 2026-12-23).
    // `keepOpen`: My Home change cards never fold (owner, 2026-12-30: "keep them open and don't close these ones").
    const wrap = (who: { name: string; photo: string | null }, line: ReactNode, card: ReactNode, person = false, keepOpen = false) => <div id={`ccc-command-message-${message.id}`} className="bb-card-host">
      <BoardDelivered name={who.name} photo={who.photo} time={at} line={line} person={person}>
      <CardFold cardKey={`card:${message.id}`} info={keepOpen ? null : byLeadFlow ? leadflowFold(byLeadFlow) : followDone ? { state: followDone.state, summary: followDone.summary, team: followDone.team?.length ? followDone.team : [followDone.name],
        startedAt: followDone.startedAt, doneAt: followDone.at } : null}><CardSendHost cardId={message.id}><ReceiptBelow.Provider value={Boolean(byLeadFlow)}>{card}</ReceiptBelow.Provider>{byLeadFlow ? <LeadFlowDone closed={byLeadFlow} cardId={message.id} /> : followDone
        ? <FollowThroughDone info={followDone} cardId={message.id} onOpen={onThread} senderDone={!person && followDone.name === who.name} />
        : <FollowThroughLine cardId={message.id} onOpen={onThread} />}</CardSendHost></CardFold>{cardChat}</BoardDelivered></div>;
    // Customer tasks are delivered by Maya inside the task card itself (it knows the task).
    if (message.quickAction === "payment_recovery") {
      // Card redesign (owner-approved 2026-12-18): Mabel's AI writes her line from the card; the new card frame below.
      const who = poster(BOARD_PERSONAS.mabel);
      return wrap(who, <AgentLine messageId={message.id} agent={who.name} status={paymentCardStatus(message.metadata)} />, <BoardPaymentCard message={message} />);
    }
    // Lockouts (owner-approved 2026-12-18): Felix (operations) reports what was done and asks before any call.
    if (message.quickAction === "lockout_case") { const who = poster(BOARD_PERSONAS.felix); return wrap(who, <AgentLine messageId={message.id} agent={who.name} status={lockoutIntro(message.body)} />, <LockoutCaseCard messageId={message.id} />); }
    // Emergencies (owner-approved 2026-12-25): a team can't make it today; Felix finds another team for each job.
    if (message.quickAction === "emergency_case") { const who = poster(BOARD_PERSONAS.felix); return wrap(who, <AgentLine messageId={message.id} agent={who.name} status={emergencyIntro(message.body)} />, <EmergencyCaseCard messageId={message.id} />); }
    if (message.quickAction === "launch27_change") {
      const who = poster(BOARD_PERSONAS.felix);
      return wrap(who, <AgentLine messageId={message.id} agent={who.name} status={launch27CardStatus(message.metadata)} />, <BoardLaunch27Card message={message} />);
    }
    // New bookings (owner, 2026-12-31: "i would rather use our new card… never close it"): Maya delivers the change card,
    // done, and it never folds.
    if (message.quickAction === NEW_BOOKING) {
      const who = poster(BOARD_PERSONAS.maya);
      return wrap(who, <AgentLine messageId={message.id} agent={who.name} status={changeCardStatus(NEW_BOOKING, message.body, message.metadata) ?? message.body} />,
        <NewBookingCard message={message} at={message.ts} agent={who} />, false, true);
    }
    // My Home changes (owner-approved demo 2026-12-30): the change card, done when nothing is left to do; a move the
    // customer only asked for waits as "Over to you". Maya's AI still writes her line, from what the card says.
    if (message.quickAction === MY_HOME_CHANGE || message.quickAction === MY_HOME_REQUEST) {
      const who = poster(BOARD_PERSONAS.maya);
      const status = changeCardStatus(message.quickAction, message.body, message.metadata);
      if (status) {
        const quiet = Boolean(byLeadFlow || (followDone && followDone.state !== "needs_you"));
        const card = message.quickAction === MY_HOME_CHANGE
          ? <MyHomeChangeCard message={message} at={message.ts} agent={who} quiet={quiet} />
          : <PortalRequestCard message={message} at={message.ts} agent={who} quiet={quiet} />;
        return wrap(who, <AgentLine messageId={message.id} agent={who.name} status={status} />, card, false, true);
      }
    }
    if (confirmationReply) return <div id={`ccc-command-message-${message.id}`}><BoardConfirmationReply alert={confirmationReply} timestamp={message.ts} messageId={message.id} metadata={message.metadata ?? null} /></div>;
    if (resolvedCallHandoff) {
      // Owner, 2026-12-18: Maya says what the call was about, from the call's own summary, outcome and length.
      const line = callIntroLine({ name: resolvedCallHandoff.callerName, summary: voiceEvidence?.summary || voiceEvidence?.endedReason || null, outcome: resolvedCallHandoff.outcome, durationSeconds: resolvedCallHandoff.durationSeconds, ts: message.ts, now: Date.now() });
      // Card redesign (owner-approved 2026-12-18): Maya's AI writes the line from the call; the card gets the shared frame.
      const who = poster(BOARD_PERSONAS.maya);
      return wrap(who, <AgentLine messageId={message.id} agent={who.name} status={line} />, <IncomingCallHandoffCard handoff={resolvedCallHandoff} evidence={voiceEvidence ?? null} timestamp={message.ts} claimMessage={{ id: message.id, metadata: message.metadata ?? null }} />);
    }
    const boardAlert = system ? systemAlertView(message.body) : null;
    // Owner, 2026-12-18: every automatic alert is introduced by an AI teammate in the first person (display only).
    const intro = system ? systemIntro(message) : null;
    // A reminder a board teammate set is posted by that teammate (owner-approved 2026-12-19).
    const aiReminder = system ? teammateReminder(message) : null;
    if (aiReminder) return wrap({ name: aiReminder.name, photo: teammatePhoto(aiReminder.name) }, renderMessageBody(aiReminder.line, mentionPattern), null);
    // Card redesign (owner-approved 2026-12-18): alerts that need someone get the shared frame (title, Urgent tag, the
    // alert's own words in the grey box, a quoted text in the white box) and Claim / Mark done. FYIs stay one line. The
    // agent's line is written by the agent's AI from the alert (never a fixed line).
    if (intro) {
      const person = intro.persona === "person";
      const who = person ? { name: message.from, photo: photoMap[message.from] ?? null } : poster(BOARD_PERSONAS[intro.persona as "maya" | "felix" | "mabel"]);
      const card = intro.keepBody ? <BoardAlertCard messageId={message.id} metadata={message.metadata ?? null} alert={boardAlert} body={message.body} quickAction={message.quickAction ?? null} /> : null;
      const line = person ? intro.line : <AgentLine messageId={message.id} agent={who.name} status={intro.line} />;
      return wrap(who, line, card, person);
    }
    if (boardAlert) return wrap(poster(BOARD_PERSONAS.felix), <AgentLine messageId={message.id} agent={poster(BOARD_PERSONAS.felix).name} status={boardAlert.title} />,
      <BoardAlertCard messageId={message.id} metadata={message.metadata ?? null} alert={boardAlert} body={message.body} quickAction={message.quickAction ?? null} />);
    if (!boardAlert && system) return wrap(poster(BOARD_PERSONAS.felix), renderMessageBody(message.body), null);
  }
  if (message.quickAction === CLAUDE_CUSTOMER_TASK_ACTION) return <div id={`ccc-command-message-${message.id}`}{...(boardLook ? { className: "bb-card-host" } : {})}><ClaudeCustomerTaskStreamCard taskId={customerTaskIdFromMessage(message)} />{boardLook && <div className="bb-card-host-chat">{cardChat}</div>}</div>;
  // Payment declined card (owner-approved 2026-12-16): Retry and the card link, in this page's alert-card style.
  if (message.quickAction === "payment_recovery") return <div id={`ccc-command-message-${message.id}`}><LivePaymentRecoveryCard message={message} /></div>;
  // Launch27 change by a migrated customer (owner, 2026-12-16): the customer, booking and buttons, in this page's alert-card style.
  if (message.quickAction === "launch27_change") return <div id={`ccc-command-message-${message.id}`}><LiveLaunch27ChangeCard message={message} /></div>;
  if (message.quickAction === "lockout_case") return <div id={`ccc-command-message-${message.id}`}><LockoutCaseCard messageId={message.id} /></div>;
  if (message.quickAction === "emergency_case") return <div id={`ccc-command-message-${message.id}`}><EmergencyCaseCard messageId={message.id} /></div>;
  if (confirmationReply) return <ConfirmationReplyCard alert={confirmationReply} timestamp={message.ts} />;
  if (resolvedCallHandoff) return <IncomingCallHandoffCard handoff={resolvedCallHandoff} evidence={voiceEvidence} timestamp={message.ts} />;
  // Command Chat polish (owner-approved 2026-12-12): alarms and longer notices read as a card; short notices keep the pill.
  const systemAlert = system ? systemAlertView(message.body) : null;
  if (systemAlert) return <SystemAlertCard alert={systemAlert} timestamp={message.ts} />;
  if (system) return <div className="ccc-message ccc-message-system"><span><Activity />{renderMessageBody(message.body)}<time>{formatTime(message.ts)}</time></span></div>;
  // Command Chat (owner-approved 2026-12-12): deleted messages keep their place (and their thread) but not their words.
  if (chatMessageFlags(message.metadata).deleted) return <DeletedLiveMessage message={message} mine={mine} team={team} photoUrl={photoUrl} photoMap={photoMap} grouped={grouped} onThread={onThread} />;
  const reactionEntries = Object.entries(reactions);
  const pinned = pinnedMessageIds.has(message.id);
  const planBody = agentPlanBody(message.body, message.metadata, mentionPattern) ?? (message.role === "agent" ? agentTablesBody(message.body, mentionPattern) : null);
  return <article id={`ccc-command-message-${message.id}`} className={`ccc-group-message ccc-group-message-${team ? "team" : "customer"} ccc-group-message-${mine ? "right" : "left"} ${superAlert ? "ccc-live-super-alert-message" : ""}${grouped ? " is-grouped" : ""}`}><Avatar name={message.from} photoUrl={photoUrl} className={`ccc-group-avatar ${team ? "ccc-group-avatar-team" : "ccc-group-avatar-dispatch"}`} /><div>{grouped
    ? <div className="ccc-message-meta ccc-live-grouped-meta"><time>{formatTime(message.ts)}</time></div>
    : <div className="ccc-message-meta"><strong>{message.from}</strong><em>{mine ? "You" : "Office"}</em>{superAlert && <em className="ccc-live-super-alert-badge" title="Super Alert"><Zap />Super Alert</em>}{pinned && <em className="ccc-live-pinned-tag"><Pin />Pinned</em>}<time>{formatTime(message.ts)}</time><ChatEditedMark metadata={message.metadata} /></div>}
    {message.replyToBody && <button type="button" className="ccc-live-quoted-reply" onClick={onThread} title={`Replying to ${message.replyToAuthor ?? "a message"}: ${message.replyToBody}`}><b>{message.replyToAuthor}</b><span>{message.replyToBody}</span></button>}
    {editing ? <ChatMessageEditor messageId={message.id} initialBody={message.body} onDone={() => setEditing(false)} /> : boardLook && superAlert ? <BoardSuperAlertBody body={message.body} mentionPattern={mentionPattern} />
      : planBody ?? <TeamChatText mentionPattern={mentionPattern}><p>{renderMessageBody(message.body, mentionPattern)}</p></TeamChatText>}<MessageCards id={message.id} from={message.from} role={message.role} metadata={message.metadata} ts={message.ts} />{grouped && (pinned || chatMessageFlags(message.metadata).editedAt) && <div className="ccc-live-grouped-notes">{pinned && <em className="ccc-live-pinned-tag"><Pin />Pinned</em>}<ChatEditedMark metadata={message.metadata} /></div>}{bookedByAgentName && <small>Booked by {bookedByAgentName}</small>}{photos.length > 0 && <div className="ccc-live-message-media">{photos.map((url) => <button type="button" key={url} onClick={() => onOpenPhoto(url, photos)} aria-label="Open command attachment"><img src={commandAttachmentUrl(url)} alt="Command attachment" /></button>)}</div>}{files.length > 0 && <ChatFileList urls={files} />}
    {reactionEntries.length > 0 && <div className="ccc-live-reaction-strip">{reactionEntries.map(([emoji, value]) => <button type="button" key={emoji} className={value.names.includes(callerName) ? "is-mine" : undefined} onClick={() => onReaction(emoji)} title={value.names.join(", ")}>{emoji} {value.count}</button>)}</div>}
    {message.replyCount > 0 && <ThreadSummaryButton count={message.replyCount} lastReplyAt={message.lastReplyAt} authors={message.replyAuthors ?? []} photoMap={photoMap} onOpen={onThread} />}
    {/* Command Chat polish (owner-approved 2026-12-12): the actions float beside the message on hover (always shown on touch screens). */}
    <div className="ccc-live-message-tools ccc-live-hover-tools" role="toolbar" aria-label="Message actions"><button type="button" onClick={() => onReaction("👍")}>👍</button><ReactionPicker onPick={onReaction} /><button type="button" className="ccc-live-quote-reply-action" onClick={onReply} aria-label="Reply" title="Reply with a quote"><Reply /></button><button type="button" className="ccc-live-thread-action" onClick={onThread} aria-label="Thread" title="Reply in thread"><MessageSquareText /></button><PinMessageButton messageId={message.id} />{!editing && <ChatMessageChangeTools message={message} scope="channel" onEdit={() => setEditing(true)} />}</div></div></article>;
}

function DeletedLiveMessage({ message, mine, team, photoUrl, photoMap, grouped, onThread }: { message: ChannelMessage; mine: boolean; team: boolean; photoUrl: string | null; photoMap: Record<string, string | null>; grouped: boolean; onThread: () => void }) {
  return <article id={`ccc-command-message-${message.id}`} className={`ccc-group-message ccc-group-message-${team ? "team" : "customer"} ccc-group-message-${mine ? "right" : "left"} ccc-live-deleted-message${grouped ? " is-grouped" : ""}`}><Avatar name={message.from} photoUrl={photoUrl} className={`ccc-group-avatar ${team ? "ccc-group-avatar-team" : "ccc-group-avatar-dispatch"}`} /><div><div className="ccc-message-meta"><strong>{message.from}</strong><time>{formatTime(message.ts)}</time></div><ChatDeletedBody from={message.from} metadata={message.metadata} />{message.replyCount > 0 && <ThreadSummaryButton count={message.replyCount} lastReplyAt={message.lastReplyAt} authors={message.replyAuthors ?? []} photoMap={photoMap} onOpen={onThread} />}</div></article>;
}

// Command Chat polish (owner-approved 2026-12-12): "3 replies · Last reply 9:31 AM" with the repliers' faces.
function ThreadSummaryButton({ count, lastReplyAt, authors, photoMap, onOpen }: { count: number; lastReplyAt: number | null | undefined; authors: string[]; photoMap: Record<string, string | null>; onOpen: () => void }) {
  const text = threadSummaryText(count, lastReplyAt);
  return <button type="button" className="ccc-live-thread-summary" onClick={onOpen} aria-label={`${text.count}${text.last ? `, ${text.last.toLowerCase()}` : ""}. Open the thread`}>
    {authors.length > 0 && <span className="ccc-live-thread-faces">{authors.map((name) => <Avatar key={name} name={name} photoUrl={photoMap[name] ?? null} className="ccc-live-thread-face" />)}</span>}
    <strong>{text.count}</strong>{text.last && <span>{text.last}</span>}<ChevronRight />
  </button>;
}

/** Card redesign (owner-approved 2026-12-18): a lead's details for its board card, only what the lead record has. */
function leadFacts(lead: CommandLead): Array<[string, string]> {
  const home = [lead.bedrooms ? `${lead.bedrooms} bed` : null, lead.bathrooms ? `${lead.bathrooms} bath` : null, lead.homeSize?.trim() || null, lead.propertyType?.trim() || null].filter(Boolean).join(" · ");
  return ([["Service", lead.serviceType?.trim() || ""], ["Home", home], ["Where", lead.location?.trim() || ""], ["Wants", lead.requestedDates?.trim() || ""],
    ["How often", lead.frequency?.trim() || ""], [lead.isBooked ? "Booked" : "Quoted", lead.priceLabel?.trim() || ""]] as Array<[string, string]>).filter(([, value]) => value);
}

/** Card redesign (owner-approved 2026-12-18): a lead that needs someone now, on the Sales board. Claim is the Leads page's own. */
function BoardLeadMoment({ lead, chip, callable, onTexts, onOpen, onClaim }: { lead: CommandLead; chip: string; callable: boolean; onTexts: () => void; onOpen: () => void; onClaim: () => void }) {
  const facts = leadFacts(lead);
  const first = cardFirstName(lead.name) || "them";
  return <BoardCard icon={<Users aria-hidden="true" />} title={lead.name} label={`Lead: ${lead.name}`} tag={lead.isBooked ? undefined : chip} tagTone="warn" className={lead.isBooked ? "is-done" : undefined}>
    <CardRows rows={[["Lead", [lead.sourceLabel || "Lead", displayPhone(lead.phone)].filter(Boolean).join(" · ")]]} />
    <CardPanel>
      {facts.length > 0 && <CardRows facts rows={facts.map(([label, value]) => [label, value, label === "Quoted" || label === "Booked" ? "is-good" : undefined])} />}
      {!lead.isBooked && <div className="bcd-links"><CardLink onClick={onTexts}>Open texts</CardLink></div>}
    </CardPanel>
    {lead.isBooked ? <DoneLine label="Booked" name={lead.claimedBy || lead.bookedByAgentName} at={null} />
      : <div className="bcd-foot">
        {lead.claimedBy ? <HasIt name={lead.claimedBy} /> : null}
        <CardButton onClick={onOpen}>Open lead</CardButton>
        {callable && lead.phone ? <a className="bcd-btn is-secondary" href={telHref(lead.phone)}>Call {first}</a> : null}
        {!lead.claimedBy && <CardButton primary onClick={onClaim}>Claim</CardButton>}
      </div>}
  </BoardCard>;
}

/** Card redesign (owner-approved 2026-12-18): an automatic alert in the shared frame, word for word, with Claim / Mark done. */
function BoardAlertCard({ messageId, metadata, alert, body, quickAction = null }: { messageId: number; metadata: string | null; alert: ReturnType<typeof systemAlertView>; body: string; quickAction?: string | null }) {
  const claim = useBoardCardClaim(messageId, metadata);
  const urgent = alert?.tone === "urgent";
  const done = Boolean(claim.state.doneBy);
  const lines = alert ? alert.lines : [body];
  // Same-day cards (owner, 2026-12-27): the team, customer and times in the grey box; no grey box when there is nothing to show.
  const facts = sameDayCardFacts(quickAction, metadata);
  return <BoardCard icon={urgent ? <AlertTriangle aria-hidden="true" /> : <Activity aria-hidden="true" />} title={alert?.title ?? firstLine(body)}
    label={alert?.title ?? "Alert"} tag={urgent && !done ? "Urgent" : undefined} tagTone="warn">
    {facts.length || lines.length || alert?.quote ? <CardPanel>
      {facts.length ? <CardRows facts rows={facts} /> : null}
      {lines.map((line, index) => <p key={index} className="bcd-alert-line">{renderMessageBody(line)}</p>)}
      {alert?.quote && <p className="bcd-said" title={alert.quote}>{alert.quote}</p>}
    </CardPanel> : null}
    {/* The customer's own photos from the photo page's "Something's not right" (owner-approved 2026-12-31). */}
    {quickAction === "reclean_request" && <AgentCleaningPhotos metadata={metadata} />}
    <ClaimFoot claim={claim} />
  </BoardCard>;
}

/** A post by an AI teammate (Maya or a board teammate): their picture, else null (a person's own message; staff post as
 * "agent" too). Owner, 2026-12-19: "any postings by agents has their picture" (.claude/skills/agent-posts). */
function aiPostPhoto(message: { from: string; role?: string | null }): string | null {
  return message.role === "agent" ? teammatePhoto(message.from) : null;
}

/** Card redesign (owner-approved 2026-12-18): an AI teammate's photo by name (Madison uses Maya's), else the staff photo. */
function boardPhotoFor(name: string, photoMap: Record<string, string | null>): string | null {
  const key = name.trim().toLowerCase();
  const persona = key === "madison" ? BOARD_PERSONAS.maya : Object.values(BOARD_PERSONAS).find((entry) => entry.name.toLowerCase() === key);
  if (persona) return persona.photo;
  for (const team of Object.values(BOARD_TEAMS)) for (const bot of team) if (bot.name.toLowerCase() === key) return bot.photo;
  return photoMap[name] ?? null;
}

// Command Chat polish (owner-approved 2026-12-12): channel notices as a two-line card (display only; the message is unchanged).
function LivePaymentRecoveryCard({ message }: { message: ChannelMessage }) {
  const utils = trpc.useUtils();
  const dismiss = trpc.opsChat.dismissSystemCard.useMutation({ onSuccess: () => { void utils.opsChat.listChannelMessages.invalidate({ channel: "command" }); } });
  return <CompactPaymentRecoveryCard msg={message} time={formatTime(message.ts)} onDismiss={() => dismiss.mutate({ messageId: message.id })} />;
}

function LiveLaunch27ChangeCard({ message }: { message: ChannelMessage }) {
  const utils = trpc.useUtils();
  const dismiss = trpc.opsChat.dismissSystemCard.useMutation({ onSuccess: () => { void utils.opsChat.listChannelMessages.invalidate({ channel: "command" }); } });
  return <CompactLaunch27ChangeCard msg={message} time={formatTime(message.ts)} onDismiss={() => dismiss.mutate({ messageId: message.id })} />;
}

function SystemAlertCard({ alert, timestamp }: { alert: NonNullable<ReturnType<typeof systemAlertView>>; timestamp: number }) {
  return <div className={`ccc-live-system-card is-${alert.tone}`} role="note">
    <header>{alert.tone === "urgent" ? <AlertTriangle /> : <Activity />}<strong>{alert.title}</strong><time>{formatTime(timestamp)}</time></header>
    {alert.lines.map((line, index) => <p key={index}>{renderMessageBody(line)}</p>)}
    {alert.quote && <blockquote title={alert.quote}>{alert.quote}</blockquote>}
  </div>;
}

export function formatCallDuration(seconds: number | null) {
  if (!seconds || seconds < 1) return "—";
  return seconds < 60 ? `0:${String(seconds).padStart(2, "0")}` : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function outcomeLabel(outcome: string) {
  return outcome.replace(/_/g, " ").replace(/\b\w/g, (character) => character.toUpperCase());
}

/** Card redesign (owner-approved 2026-12-18): a call someone needs to follow up on (callback, voicemail, a call that didn't finish). */
export function callNeedsFollowUp(cue: string, outcome: string): boolean {
  return cue === "Callback" || cue === "Voicemail" || /voicemail|callback|fail|error|abandon|missed|no[_ ]?answer|transfer|hang/i.test(outcome);
}

export function callCueLabel(value: string | null) {
  const text = value?.toLowerCase() ?? "";
  if (/cancel|stop|refund/.test(text)) return "Cancellation";
  if (/book|reserve|schedule|appointment/.test(text)) return "Booking request";
  if (/quote|estimate|price/.test(text)) return "Quote request";
  if (/callback|call back|return/.test(text)) return "Callback";
  if (/voicemail|voice mail/.test(text)) return "Voicemail";
  return value?.trim() ? "Call summary" : "AI call";
}

function IncomingCallHandoffCard({ handoff, evidence, timestamp, claimMessage }: { handoff: IncomingCallHandoff; evidence: VoiceCallEvidence | null; timestamp: number;
  /** Board cards only: the message that keeps Claim / Mark done. */ claimMessage?: { id: number; metadata: string | null } }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const recordingUrl = proxyRecordingUrl(handoff.recordingUrl);
  const playLabel = recordingUrl ? (playing ? "Pause incoming call recording" : "Play incoming call recording") : "Recording unavailable";
  const cue = callCueLabel(evidence?.summary || evidence?.endedReason);
  const preloadedTranscript = evidence?.transcript?.trim() || null;
  const transcriptQuery = trpc.voice.getCallTranscript.useQuery({ vapiCallId: handoff.vapiCallId ?? "" }, {
    enabled: detailsOpen && !preloadedTranscript && Boolean(evidence?.hasTranscript && handoff.vapiCallId), staleTime: 5 * 60_000,
    trpc: { context: { batch: "none" } },
  });
  const transcript = preloadedTranscript || transcriptQuery.data?.transcript?.trim() || null;
  const transcriptPending = !transcript && Boolean(evidence?.hasTranscript) && transcriptQuery.isLoading;
  const detailText = evidence?.summary?.trim() || evidence?.endedReason?.trim() || null;
  const boardLook = Boolean(useTaskPopupLook()["data-cct-look"]);
  const claim = useBoardCardClaim(claimMessage?.id ?? 0, claimMessage?.metadata ?? null);
  const togglePlayback = () => {
    if (!audioRef.current) return;
    if (audioRef.current.paused) void audioRef.current.play();
    else audioRef.current.pause();
  };
  if (boardLook) {
    // Baseboard board (owner, 2026-12-18): the prototype's plain call card. Same data and functions as below: caller,
    // number, outcome, call type, date, time, length, the summary, the recording and the transcript (loaded on opening).
    // Owner, 2026-12-18: no "—" placeholders when the call's length isn't known.
    const length = formatCallDuration(handoff.durationSeconds);
    const duration = length === "—" ? null : length;
    // Card redesign (owner-approved 2026-12-18): everything inside stays; it sits in the shared frame with the same bottom row.
    // Calls that need someone (a callback, a voicemail, a call that didn't finish) get Claim / Mark done; calls Madison
    // finished on her own show "Handled · Madison" with no buttons (owner's default).
    const followUp = callNeedsFollowUp(cue, handoff.outcome);
    return <section className="bcd-card bcd-call" aria-label={`AI-handled inbound call from ${handoff.callerName}`}>
      <div className="bb-call-head">
        <span className="bb-call-icon" aria-hidden="true">↙</span>
        <div><strong>{handoff.callerName}</strong><div className="bb-call-muted">{handoff.callerPhone ? formatPhoneDisplay(handoff.callerPhone) : "No number"}</div></div>
        <span className={`bb-call-outcome${followUp ? " bb-call-attention" : ""}`}>{outcomeLabel(handoff.outcome)}</span>
      </div>
      <div className="bb-call-meta">{["Inbound", cue, dateLabel(timestamp), formatTime(timestamp), duration].filter(Boolean).join(" · ")}</div>
      {detailText ? <p>{detailText}</p> : null}
      {recordingUrl ? <audio controls preload="none" src={recordingUrl} aria-label={`Call recording for ${handoff.callerName}`} /> : null}
      <div className="bb-call-note">{recordingUrl ? (duration ? `Recording available · ${duration}` : "Recording available") : "No recording stored"}</div>
      {transcript || evidence?.hasTranscript ? <details className="bcd-transcript-box" onToggle={(event) => setDetailsOpen((event.currentTarget as HTMLDetailsElement).open)}>
        <summary>View transcript</summary>
        {transcript ? transcriptLines(transcript).map((line, index) => <div className="bb-call-line" key={index}>{line.who ? <strong>{line.who}</strong> : null}<span>{line.text}</span></div>)
          : transcriptPending ? <p className="bb-call-muted">Loading transcript…</p>
          : detailsOpen ? <p className="bb-call-muted">No transcript stored.</p> : null}
      </details> : <div className="bb-call-note">No transcript stored</div>}
      {claimMessage ? followUp || claim.state.claimedBy || claim.state.doneBy ? <ClaimFoot claim={claim} />
        : <DoneLine label="Handled" name="Madison" agent at={timestamp} /> : null}
    </section>;
  }
  return <article className="ccc-voice-handoff" aria-label={`AI-handled inbound call from ${handoff.callerName}`}>
    <header><div className="ccc-voice-handoff-identity"><img src={customerPortraitFor(handoff.callerName)} alt={`Caller portrait illustration for ${handoff.callerName}`} /><span><strong>{handoff.callerName}</strong><small><AudioLines />AI-handled inbound call{handoff.callerPhone && <>{" · "}{handoff.callerPhone}</>}</small></span></div><b>{outcomeLabel(handoff.outcome)}</b></header>
    <div className="ccc-voice-handoff-player"><button type="button" aria-label={playLabel} disabled={!recordingUrl} onClick={togglePlayback}><Play fill="currentColor" /></button><span className="ccc-voice-handoff-waveform" aria-hidden="true">{VOICE_HANDOFF_BARS.map((height, index) => <i key={index} className={index < 11 ? "is-blue" : index < 30 ? "is-olive" : index < 41 ? "is-amber" : "is-silver"} style={{ height: `${height}%` }} />)}</span><time>{formatCallDuration(handoff.durationSeconds)}</time></div>
    {recordingUrl && <audio ref={audioRef} src={recordingUrl} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} preload="metadata" />}
    <footer><span><Headphones />{recordingUrl ? (playing ? "Playing call recording" : "Recording available") : "No recording stored"}</span><time>{dateLabel(timestamp)} · {formatTime(timestamp)}</time></footer>
    <div className="ccc-voice-handoff-details">
      <span className="ccc-voice-handoff-cue">{cue}</span>
      {(detailText || transcript || evidence?.hasTranscript) && <button type="button" onClick={() => setDetailsOpen((open) => !open)} aria-expanded={detailsOpen} className="ccc-voice-handoff-details-toggle">{detailsOpen ? "Hide call details" : "View call details"}<ChevronDown className={detailsOpen ? "is-open" : ""} /></button>}
      {detailsOpen && <div className="ccc-voice-handoff-details-panel">
        {detailText && <p><strong>Call cue</strong>{detailText}</p>}
        {transcript && <div><strong>Transcript</strong><pre>{transcript}</pre></div>}
        {transcriptPending && <div><strong>Transcript</strong><p>Loading transcript…</p></div>}
      </div>}
    </div>
  </article>;
}

function renderMentionBody(body: string, mentionPattern: RegExp | null): ReactNode {
  if (!mentionPattern) return body;
  const matches = Array.from(body.matchAll(new RegExp(mentionPattern.source, "gi")));
  if (!matches.length) return body;
  const content: ReactNode[] = [];
  let cursor = 0;
  matches.forEach((match, index) => {
    const start = match.index ?? 0;
    if (start > cursor) content.push(body.slice(cursor, start));
    content.push(<mark className="ccc-live-mention" key={`${start}-${index}`}>{match[0]}</mark>);
    cursor = start + match[0].length;
  });
  if (cursor < body.length) content.push(body.slice(cursor));
  return content;
}

const MESSAGE_URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;

function messageUrlHref(value: string) {
  return value.startsWith("www.") ? `https://${value}` : value;
}

function renderMessageBody(body: string, mentionPattern: RegExp | null = null): ReactNode {
  const content: ReactNode[] = [];
  let cursor = 0;
  for (const match of Array.from(body.matchAll(MESSAGE_URL_PATTERN))) {
    const start = match.index ?? 0;
    if (start > cursor) content.push(<ChatTextSegment key={`t${cursor}`} text={body.slice(cursor, start)} mentionPattern={mentionPattern} renderMentions={renderMentionBody} />);
    const rawUrl = match[0];
    const punctuation = rawUrl.match(/[.,!;:]+$/)?.[0] ?? "";
    const url = punctuation ? rawUrl.slice(0, -punctuation.length) : rawUrl;
    // In team chat a link shows as a short chip with the site name; everywhere else it is the full link, as before.
    content.push(<ChatMessageLink key={`${start}-${url}`} url={url} plain={<a className="ccc-live-message-link" href={messageUrlHref(url)} target="_blank" rel="noreferrer">{url}</a>} />);
    if (punctuation) content.push(punctuation);
    cursor = start + rawUrl.length;
  }
  if (cursor < body.length) content.push(<ChatTextSegment key={`t${cursor}`} text={body.slice(cursor)} mentionPattern={mentionPattern} renderMentions={renderMentionBody} />);
  return content.length ? content : body;
}

function ConfirmationReplyCard({ alert, timestamp }: { alert: ConfirmationReplyAlert; timestamp: number }) {
  const isCancellation = alert.intent === "cancellation";
  const attachmentHost = alert.replyUrl ? (() => {
    try { return new URL(alert.replyUrl).hostname.replace(/^www\./, ""); } catch { return "external attachment"; }
  })() : null;
  const status = isCancellation ? "Cancellation request" : alert.intent === "reschedule" ? "Wants to reschedule" : "Needs clarification";
  return <article className={`ccc-group-message ccc-group-message-left ccc-live-confirmation-message ${isCancellation ? "is-cancellation" : "is-unclear"}`}>
    <span className={`ccc-group-avatar ccc-live-confirmation-avatar ${isCancellation ? "is-cancellation" : "is-unclear"}`}><Phone /></span>
    <div>
      <div className="ccc-message-meta"><strong>{alert.customerName}</strong><em>{status}</em><time>{formatTime(timestamp)}</time></div>
      <p><span className="ccc-live-confirmation-label">Confirmation reply</span>{alert.serviceDate && <span className="ccc-live-confirmation-date">Service date · {alert.serviceDate}</span>}{alert.replyUrl ? <>Media link received · {attachmentHost}</> : <>“{alert.replyText}”</>}</p>
      <a className="ccc-live-confirmation-action" href="/admin/confirmation-calls">Open Confirmation Calls <ChevronRight /></a>
    </div>
  </article>;
}

// Baseboard board (owner, 2026-12-18: "improve the look of super alerts … formatting isn't great"): the alert's text in
// clean paragraphs, one line per point, with "Name: …" labels in bold. Same words; the old page keeps its look.
function BoardSuperAlertBody({ body, mentionPattern }: { body: string; mentionPattern: RegExp | null }) {
  return <div className="bb-super-alert-body">{superAlertParagraphs(body).map((paragraph, index) => <p key={index}>{paragraph.map((line, row) =>
    <Fragment key={row}>{row > 0 && <br />}{line.label && <strong>{line.label}: </strong>}{renderMessageBody(line.text, mentionPattern)}</Fragment>)}</p>)}</div>;
}

/** Baseboard board cards open a customer's text conversation on the board (null on the old page). */
const BoardConversationOpener = createContext<((phone: string, name: string | null) => void) | null>(null);
/** Boards (owner, 2026-12-18): confirmation replies Maya's task card already covers (same text): shown as the customer's own text only. */
const CoveredConfirmations = createContext<ReadonlySet<number>>(new Set());
/** Boards (owner-approved 2026-12-21): every reply to the same confirmation, in order, for the one card that shows them. */
const ConfirmationReplies = createContext<ReadonlyMap<number, string[]>>(new Map());

// Baseboard board (owner, 2026-12-18: "these are employees we need full context on the card and in the conversation from
// the ai agent"): Felix explains the customer's reply to a confirmation, and the card shows who, which cleaning (time,
// team, address), the exact reply and the buttons to open the conversation or Confirmation Calls. Same data and link as
// ConfirmationReplyCard, plus the customer profile lookup the SMS pages already use.
function BoardConfirmationReply({ alert, timestamp, messageId, metadata }: { alert: ConfirmationReplyAlert; timestamp: number; messageId: number; metadata: string | null }) {
  const isCancellation = alert.intent === "cancellation";
  const openConversation = useContext(BoardConversationOpener);
  const covered = useContext(CoveredConfirmations).has(messageId);
  // Owner-approved 2026-12-21: the board's own agent posts it, and one card holds every reply to the same confirmation.
  const who = boardPoster(useContext(CurrentBoard), BOARD_PERSONAS.felix);
  const allReplies = useContext(ConfirmationReplies).get(messageId) ?? null;
  const claim = useBoardCardClaim(messageId, metadata);
  const phone = alert.phone ?? null;
  const profile = trpc.leadflowJobs.customerProfile.useQuery({ phone: phone ?? "" }, { enabled: Boolean(phone), staleTime: 60_000, refetchOnWindowFocus: false });
  const attachmentHost = alert.replyUrl ? (() => {
    try { return new URL(alert.replyUrl).hostname.replace(/^www\./, ""); } catch { return "external attachment"; }
  })() : null;
  const name = alert.customerName !== "Customer" ? alert.customerName : profile.data?.name || alert.customerName;
  const history = (profile.data?.history ?? []) as ProfileVisit[];
  const visit = (alert.serviceDate ? history.find((record) => record.date === alert.serviceDate) : null) ?? null;
  // Owner, 2026-12-18: when Maya's task card covers this text, keep the customer's own text and drop the extra card.
  if (covered) return <BoardDelivered person name={name} time={feedTime(timestamp)} line={alert.replyUrl ? `Sent a link · ${attachmentHost}` : alert.replyText} className="bb-delivered-team">
    {phone && openConversation && <button type="button" className="bb-feed-link" onClick={() => openConversation(phone, name)} aria-label={`Open and reply to ${name}`}><MessageSquare />View conversation and reply →</button>}
  </BoardDelivered>;
  // Card redesign (owner-approved 2026-12-18): the approved text-card frame. What they replied in the grey box with the
  // cleaning it's about under it (amber when they want to cancel), the conversation and profile links, Call, Claim / Mark done.
  const first = cardFirstName(name) && !/^(customer|unknown)/i.test(name) ? cardFirstName(name) : null;
  const done = Boolean(claim.state.doneBy);
  const replyLine = (text: string) => /^https?:\/\/\S+$/i.test(text) ? `Sent a link · ${(() => { try { return new URL(text).hostname.replace(/^www\./, ""); } catch { return "external attachment"; } })()}` : text;
  const repliesText = allReplies && allReplies.length > 1 ? allReplies.map((text) => `"${text}"`).join(", then ") : null;
  const status = [repliesText ? `${first ?? "The customer"} sent ${allReplies!.length} replies to the confirmation: ${repliesText}.` : null,
    confirmationIntro({ name, intent: alert.intent, replyText: alert.replyText, serviceDate: alert.serviceDate, isLink: Boolean(alert.replyUrl), now: timestamp }),
    visit ? `The cleaning: ${visitLine(visit, timestamp)}${visit.address ? ` at ${visit.address}` : ""}.` : null].filter(Boolean).join(" ");
  const slot = visit || alert.serviceDate ? <CardSlot visit slot={{ label: first ? `The cleaning ${first} means` : "The cleaning", tone: isCancellation ? "gone" : "plain",
    day: visit ? visitDay(visit.date, timestamp) : visitDay(alert.serviceDate!, timestamp),
    time: [visitClock(visit?.serviceDateTime), visit?.address?.trim() || null].filter(Boolean).join(" · ") || undefined,
    team: [visit?.serviceName?.trim() || null, visit?.teamName?.trim() || null].filter(Boolean).join(" · ") || undefined }} /> : null;
  return <BoardDelivered name={who.name} photo={who.photo} time={feedTime(timestamp)} line={<AgentLine messageId={messageId} agent={who.name} status={status} />}>
    <BoardCard icon={<TextBubbleIcon />} title="Confirmation reply" label={`Confirmation reply from ${name}`}
      tag={done ? undefined : isCancellation ? "Cancellation request" : alert.intent === "reschedule" ? "Wants to reschedule" : "Needs clarification"} tagTone={isCancellation || alert.intent === "reschedule" ? "warn" : "info"}>
      <CardRows rows={[["From", [name, displayPhone(phone)].filter(Boolean).join(" · ")]]} />
      <CardPanel label={`${first ?? "They"} replied`}>
        {allReplies && allReplies.length > 1
          ? allReplies.map((text, index) => <p key={index} className="bcd-quote">{replyLine(text)}</p>)
          : <p className="bcd-quote">{alert.replyUrl ? <>Sent a link · {attachmentHost}</> : alert.replyText}</p>}
        {!done && slot}
        {phone && <div className="bcd-links">
          {openConversation && <CardLink onClick={() => openConversation(phone, name)}>Open the conversation</CardLink>}
          {!done && <CardLink href={customerProfileHref(phone)}>Customer profile</CardLink>}
        </div>}
      </CardPanel>
      <ClaimFoot claim={claim} claimPrimary actions={phone ? <a className="bcd-btn is-secondary" href={telHref(phone)}>Call {first ?? "customer"}</a> : undefined} />
    </BoardCard>
  </BoardDelivered>;
}

/**
 * A thread's AI teammates (owner, 2026-12-28: "if i mention grant nothing happens"): the board's own first, then every other
 * board's, so any of them can be @'d or added in any thread. Nothing is added where the board has no AI teammates.
 */
const THREAD_TEAM_CACHE = new WeakMap<readonly AiTeammate[], readonly AiTeammate[]>();
function threadAiTeam(own: readonly AiTeammate[]): readonly AiTeammate[] {
  if (!own.length) return own;
  // The same list each time for the same board, so screens that remember it don't redraw for nothing.
  const cached = THREAD_TEAM_CACHE.get(own);
  if (cached) return cached;
  const seen = new Set(own.map((member) => member.name));
  const rest = Object.values(BOARD_TEAMS).flat().filter((member) => !seen.has(member.name) && Boolean(seen.add(member.name)));
  const team = [...own, ...rest];
  THREAD_TEAM_CACHE.set(own, team);
  return team;
}

function ThreadPanel({ thread, loadingReplies = false, doneInfo = null, callerName, draft, pending, photoMap, onDraft, onSend, onClose, boardName = "", aiTeam = NO_AI_TEAM, onTeammate }: { loadingReplies?: boolean; boardName?: string; aiTeam?: readonly AiTeammate[]; onTeammate?: (name: string, action: "joined" | "left") => void; doneInfo?: FollowThroughInfo | null; thread: { parent: { id: number; ts: number; from: string; role: string; body: string; mediaUrl: string | null; quickAction: string | null; threadParentId: number | null; metadata?: string | null } | null; replies: Array<{ id: number; ts: number; from: string; role: string; body: string; mediaUrl: string | null; quickAction: string | null; threadParentId: number | null; metadata?: string | null }> } | undefined; callerName: string; draft: string; pending: boolean; photoMap: Record<string, string | null>; onDraft: (value: string) => void; onSend: () => void; onClose: () => void }) {
  // Command Chat part 2 (owner-approved 2026-12-12): photos and files, @mention suggestions, "Typing…" and reactions in threads.
  const extras = useCommandChatExtras();
  const parentId = thread?.parent?.id ?? 0;
  const typingKey = parentId ? `thread:${parentId}` : "";
  const typing = useTypingSender(typingKey);
  const typers = useTypers(typingKey, parentId > 0);
  const { upload, uploading } = useChatAttachmentUpload(extras.onNotice);
  const [caret, setCaret] = useState(0);
  // Board threads (owner-approved 2026-12-23): the Hyperagent-style pane, the AI teammates in the thread, blue @names.
  const boardLook = Boolean(useTaskPopupLook()["data-cct-look"]);
  const teamNames = useMemo(() => aiTeam.map((member) => member.name), [aiTeam]);
  const tagNames = useMemo(() => boardLook ? Array.from(new Set([...teamNames, ...extras.mentionNames])) : extras.mentionNames, [boardLook, extras.mentionNames, teamNames]);
  const mention = useMentionSuggestions(tagNames, draft, caret);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const send = () => { typing.stop(); onSend(); };
  const listRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const replyRows = thread?.replies ?? [];
  const members = useMemo(() => thread?.parent ? threadMembers([thread.parent, ...(thread.replies ?? [])], teamNames) : [], [thread, teamNames]);
  const loaded = Boolean(thread?.parent);
  // Follow (owner, 2026-12-28, like Slack): you follow a thread you started, replied in or were @'d in, unless you pressed
  // Unfollow; Follow / Following in the header saves your own choice (the same mark the Threads page uses).
  const utils = trpc.useUtils();
  const followState = trpc.opsChat.threadFollowState.useQuery({ parentId }, { enabled: boardLook && parentId > 0, staleTime: 30_000, retry: false });
  const setFollow = trpc.opsChat.setThreadFollow.useMutation({
    onSuccess: () => { void Promise.all([utils.opsChat.threadFollowState.invalidate({ parentId }), utils.opsChat.threadsUnreadCount.invalidate(), utils.opsChat.threadsInbox.invalidate()]); },
    onError: () => extras.onNotice("Follow could not be saved. Try again."),
  });
  const inThread = useMemo(() => {
    if (!thread?.parent) return false;
    const mine = (name: string) => name === callerName;
    const pattern = mentionPatternFor([callerName]);
    return [thread.parent, ...(thread.replies ?? [])].some((row) => mine(row.from) || (!mine(row.from) && Boolean(pattern?.test(row.body ?? ""))));
  }, [callerName, thread]);
  const following = !boardLook || !followState.isFetched ? null : setFollow.isPending && setFollow.variables ? setFollow.variables.following
    : followState.data?.mark === null || followState.data?.mark === undefined ? inThread : followState.data.mark === 1;
  // The thread opens at its newest reply, and follows new replies while you are at the bottom.
  useLayoutEffect(() => {
    if (!boardLook || !loaded) return;
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
    setAtBottom(true);
  }, [boardLook, loaded, parentId]);
  useEffect(() => {
    if (!boardLook || !atBottom) return;
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [boardLook, replyRows.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // Esc closes the thread (not while a photo, a pop-up, a menu or the @ list is open).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const mentionOpenRef = useRef(false);
  mentionOpenRef.current = mention.suggestions.length > 0;
  useEffect(() => {
    if (!boardLook) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || mentionOpenRef.current) return;
      if (document.querySelector(".ccc-live-photo-lightbox, .ccc-modal-backdrop, [role='dialog'][aria-modal='true']")) return;
      closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [boardLook]);
  const pickMention = (name: string) => {
    const next = mention.pick(name);
    onDraft(next.draft);
    setCaret(next.caret);
    requestAnimationFrame(() => { textareaRef.current?.focus(); textareaRef.current?.setSelectionRange(next.caret, next.caret); });
  };
  const attach = async (file: File | undefined) => {
    const url = await upload(file, extras.threadMedia);
    if (url) extras.setThreadMedia((current) => [...current, url]);
  };
  if (boardLook) {
    const parent = thread?.parent ?? null;
    const parentPhotos = parent ? mediaUrls(parent.mediaUrl).filter((url) => !isChatFileUrl(url)) : [];
    const realReplies = replyRows.filter((entry) => !threadTeammateEvent(entry.metadata ?? null));
    const pinId = parent ? extras.pinnedMessageIds.get(parent.id) : undefined;
    const copyLink = () => {
      const url = new URL(window.location.href);
      url.searchParams.set("thread", String(parentId));
      const done = () => extras.onNotice("Link copied");
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(url.toString()).then(done, () => extras.onNotice("The link could not be copied."));
      else extras.onNotice("The link could not be copied.");
    };
    const hint = members.length === 1 ? `${members[0]} is in this thread · answers without an @`
      : members.length > 1 ? `${members.slice(0, -1).join(", ")} and ${members[members.length - 1]} are in this thread · no @ needed`
      : aiTeam.length ? "@ a teammate or use Add teammate to bring one in" : "";
    const jump = () => { const list = listRef.current; if (list) list.scrollTo({ top: list.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); };
    return <section className="ccc-live-thread-panel bb-thread-panel" aria-label="Thread">
      <BoardThreadHeader title={parent ? threadTitle(parent.body, parent.from, parentPhotos.length > 0) : "Thread"} boardName={boardName} replyCount={realReplies.length} team={aiTeam} members={members}
        following={parent ? following : null} onFollow={(next) => { if (parentId > 0) setFollow.mutate({ parentId, following: next }); }}
        pinned={Boolean(pinId)} onTeammate={parent ? onTeammate : undefined} onCopyLink={copyLink} onPin={() => { if (!parent) return; if (pinId) extras.onUnpin(pinId); else extras.onPinMessage(parent.id); }} onClose={onClose} />
      <div className="bb-thread-scrollwrap">
        <div className="ccc-live-thread-messages" ref={listRef} onScroll={(event) => { const list = event.currentTarget; setAtBottom(list.scrollHeight - list.scrollTop - list.clientHeight < 80); }}>
          {!parent ? <div className="ccc-live-empty"><Loader2 className="animate-spin" />Loading thread…</div> : <>
            <LiveThreadEntry entry={parent} mine={parent.from === callerName} photo={aiPostPhoto(parent) ?? photoMap[parent.from] ?? null} root />
            <ThreadRepliesDivider count={realReplies.length} />
            {loadingReplies && <div className="ccc-live-empty bb-thread-loading-replies"><Loader2 className="animate-spin" />Loading replies…</div>}
            {replyRows.map((entry) => {
              const event = threadTeammateEvent(entry.metadata ?? null);
              return event ? <ThreadTeammateLine key={entry.id} text={threadTeammateLine(event.name, event.action)} photo={teammatePhoto(event.name)} />
                : <LiveThreadEntry entry={entry} key={entry.id} mine={entry.from === callerName} photo={aiPostPhoto(entry) ?? photoMap[entry.from] ?? null} />;
            })}
            {doneInfo && (doneInfo.state === "handled" || doneInfo.state === "checked") ? <div className="bb-thread-wrapup"><WrapUpLine info={{ state: doneInfo.state, summary: doneInfo.summary, team: doneInfo.team?.length ? doneInfo.team : [doneInfo.name], startedAt: doneInfo.startedAt, doneAt: doneInfo.at }} /></div> : null}
          </>}
        </div>
        <JumpToNewest show={loaded && !atBottom} onJump={jump} />
      </div>
      <LiveCallDock calls={typers.calls ?? []} photoFor={(name) => photoMap[name] ?? teammatePhoto(name)} />
      <TypingLine typers={typers.names} agents={typers.agents} doing={typers.doing} photoFor={(name) => photoMap[name] ?? teammatePhoto(name)} />
      <footer className="ccc-live-thread-composer bb-thread-composer">
        {/* Light @ list (owner, 2026-12-28): AI teammates with photo and job, then people; Enter picks the first row. */}
        {mention.suggestions.length > 0 && <div className="ccc-live-mention-picker ccc-live-thread-mention-picker bb-mention-picker" role="listbox" aria-label="Mention a team member">{mention.suggestions.map((name, index) => { const mate = aiTeam.find((member) => member.name === name); return <button type="button" role="option" aria-selected={index === 0} className={index === 0 ? "active" : ""} key={name} onMouseDown={(event) => { event.preventDefault(); pickMention(name); }}>{mate ? <span className="bb-mention-avatar"><img src={mate.photo} alt="" /></span> : <Avatar name={name} photoUrl={photoMap[name] ?? null} className="bb-mention-avatar" />}<span>{name}</span><small>{mate ? mate.role : `@${name}`}</small></button>; })}</div>}
        <div className="bb-thread-composer-box">
          {extras.threadMedia.length > 0 && <div className="ccc-live-attachments">{extras.threadMedia.map((url) => <PendingAttachment key={url} url={url} displayUrl={commandAttachmentUrl} onRemove={() => extras.setThreadMedia((current) => current.filter((item) => item !== url))} />)}</div>}
          <MentionTextarea textareaRef={textareaRef} names={tagNames} value={draft} aria-label="Reply in thread" placeholder="Reply…"
            onChange={(event) => { onDraft(event.target.value); setCaret(event.target.selectionStart ?? event.target.value.length); typing.typed(); }}
            onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); if (mention.suggestions.length) pickMention(mention.suggestions[0]); else send(); } }} />
          <div className="bb-thread-composer-row">
            <button type="button" className="ccc-live-dm-attach" aria-label="Attach photo or file" disabled={uploading} onClick={() => fileRef.current?.click()}>{uploading ? <Loader2 className="animate-spin" /> : <Plus />}</button>
            <span className="bb-thread-composer-hint">{hint}</span>
            <button type="button" className="bb-thread-send" aria-label="Send thread reply" disabled={(!draft.trim() && !extras.threadMedia.length) || pending} onClick={send}>{pending ? <Loader2 className="animate-spin" /> : <Send />}Send</button>
          </div>
        </div>
        <input ref={fileRef} type="file" accept={CHAT_ATTACH_ACCEPT} className="ccc-live-file-input" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void attach(file); }} />
      </footer>
    </section>;
  }
  return <section className="ccc-live-thread-panel" aria-label="Command thread"><header><div><MessageSquare /><span><strong>Thread</strong><small>Command discussion</small></span></div><button type="button" aria-label="Close command thread" onClick={onClose}><X /></button></header><div className="ccc-live-thread-messages">{!thread?.parent ? <div className="ccc-live-empty"><Loader2 className="animate-spin" />Loading thread…</div> : <><LiveThreadEntry entry={thread.parent} mine={thread.parent.from === callerName} photo={aiPostPhoto(thread.parent) ?? photoMap[thread.parent.from] ?? null} root />{thread.replies.map((entry) => <LiveThreadEntry entry={entry} key={entry.id} mine={entry.from === callerName} photo={aiPostPhoto(entry) ?? photoMap[entry.from] ?? null} />)}{doneInfo && (doneInfo.state === "handled" || doneInfo.state === "checked") ? <div className="bb-thread-wrapup"><WrapUpLine info={{ state: doneInfo.state, summary: doneInfo.summary, team: doneInfo.team?.length ? doneInfo.team : [doneInfo.name], startedAt: doneInfo.startedAt, doneAt: doneInfo.at }} /></div> : null}</>}</div><TypingLine typers={typers.names} agents={typers.agents} doing={typers.doing} photoFor={(name) => photoMap[name] ?? teammatePhoto(name)} /><footer className="ccc-live-dm-composer ccc-live-thread-composer">{mention.suggestions.length > 0 && <div className="ccc-live-mention-picker ccc-live-thread-mention-picker" role="listbox" aria-label="Mention a team member">{mention.suggestions.map((name) => <button type="button" role="option" aria-selected={false} key={name} onMouseDown={(event) => { event.preventDefault(); pickMention(name); }}>@{name}</button>)}</div>}{extras.threadMedia.length > 0 && <div className="ccc-live-attachments">{extras.threadMedia.map((url) => <PendingAttachment key={url} url={url} displayUrl={commandAttachmentUrl} onRemove={() => extras.setThreadMedia((current) => current.filter((item) => item !== url))} />)}</div>}<button type="button" className="ccc-live-dm-attach" aria-label="Attach photo or file" disabled={uploading} onClick={() => fileRef.current?.click()}>{uploading ? <Loader2 className="animate-spin" /> : <Paperclip />}</button><textarea ref={textareaRef} value={draft} onChange={(event) => { onDraft(event.target.value); setCaret(event.target.selectionStart ?? event.target.value.length); typing.typed(); }} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); if (mention.suggestions.length) pickMention(mention.suggestions[0]); else send(); } }} placeholder="Reply in thread…" /><button type="button" aria-label="Send thread reply" disabled={(!draft.trim() && !extras.threadMedia.length) || pending} onClick={send}>{pending ? <Loader2 className="animate-spin" /> : <Send />}</button><input ref={fileRef} type="file" accept={CHAT_ATTACH_ACCEPT} className="ccc-live-file-input" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void attach(file); }} /></footer></section>;
}

/**
 * Threads page (owner, 2026-12-24: "they use the new thread design"): the boards' own thread pane for one thread, outside a
 * board. The same ThreadPanel, header, replies, Add teammate, typing line and composer as on the board; replies and
 * teammates go through the same sendMessage / threadTeammate calls. Only what the board page normally provides around the
 * pane (photos, reactions, pins, the photo viewer, short notices) is supplied here.
 */
export function StandaloneBoardThread({ parentId, channel, callerName, onClose, onChanged }: { parentId: number; channel: string; callerName: string; onClose: () => void; onChanged?: () => void }) {
  const utils = trpc.useUtils();
  const aiTeam: readonly AiTeammate[] = threadAiTeam(channel === "command" ? COMMAND_AI_TEAM : boardTeam(channel));
  const { data: thread } = trpc.opsChat.getThreadReplies.useQuery({ parentId }, { refetchInterval: 8_000, refetchOnWindowFocus: true });
  const { data: photosData } = trpc.opsChat.getAllAgentPhotoMap.useQuery(undefined, { retry: false, staleTime: 5 * 60 * 1000 });
  const photoMap = useMemo(() => ({ ...(photosData?.photos ?? {}), ...Object.fromEntries(aiTeam.map((member) => [member.name, member.photo])) }), [aiTeam, photosData?.photos]);
  const mentionNames = useMemo(() => Object.keys(photosData?.photos ?? {}).filter((name) => name && name !== callerName).sort(), [callerName, photosData?.photos]);
  const [draft, setDraft] = useState("");
  const [threadMedia, setThreadMedia] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(""), 3000);
  }, []);
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);
  const [lightbox, setLightbox] = useState<{ urls: string[]; index: number } | null>(null);
  // Reactions on the thread's messages, as on the board.
  const reactionIds = useMemo(() => [thread?.parent?.id ?? 0, ...(thread?.replies ?? []).map((reply) => reply.id)].filter((id) => id > 0), [thread]);
  const reactionsMutation = trpc.opsChat.getReactions.useMutation();
  const [reactionRows, setReactionRows] = useState<Array<{ messageId: number; callerName: string; emoji: string }>>([]);
  const loadReactions = useCallback(() => {
    if (!reactionIds.length) { setReactionRows([]); return; }
    void reactionsMutation.mutateAsync({ messageIds: reactionIds }).then((result) => setReactionRows(result.reactions)).catch(() => setReactionRows([]));
  }, [reactionIds.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { loadReactions(); }, [loadReactions]);
  const toggleReaction = trpc.opsChat.toggleReaction.useMutation({ onSuccess: loadReactions });
  const reactionsByMessage = useMemo(() => {
    const grouped: Record<number, Record<string, { count: number; names: string[] }>> = {};
    for (const item of reactionRows) {
      const byEmoji = grouped[item.messageId] ?? (grouped[item.messageId] = {});
      const entry = byEmoji[item.emoji] ?? (byEmoji[item.emoji] = { count: 0, names: [] });
      entry.count += 1;
      entry.names.push(item.callerName);
    }
    return grouped;
  }, [reactionRows]);
  // Pins, as on the board.
  const { data: pins = [] } = trpc.opsChat.listCommandPins.useQuery(undefined, { retry: false, refetchInterval: 30_000 });
  const refreshPins = () => { void utils.opsChat.listCommandPins.invalidate(); };
  const addPin = trpc.opsChat.addCommandPin.useMutation({ onSuccess: refreshPins, onError: (error) => showNotice(error.message || "That could not be pinned. Please try again.") });
  const removePin = trpc.opsChat.removeCommandPin.useMutation({ onSuccess: refreshPins, onError: (error) => { refreshPins(); showNotice(error.message || "The pin could not be removed. Please try again."); } });
  const pinnedMessageIds = useMemo(() => new Map((pins as ChatPin[]).filter((pin) => pin.messageId).map((pin) => [pin.messageId!, pin.id])), [pins]);
  // A tapped answer in an AI teammate's "Needs you" box (owner-approved 2026-12-27): a reply in this thread.
  const quickSend = trpc.opsChat.sendMessage.useMutation();
  const quickReply = async (threadParentId: number, text: string) => {
    try {
      await quickSend.mutateAsync({ channel, body: text, authorName: callerName || "MIB Team", authorRole: "office", threadParentId });
      void utils.opsChat.getThreadReplies.invalidate({ parentId: threadParentId });
      onChanged?.();
    } catch (error) {
      showNotice("Message could not be sent. Please try again.");
      throw error;
    }
  };
  const extras = useMemo<CommandChatExtras>(() => ({
    mentionPattern: displayMentionPattern([...mentionNames, ...aiTeam.map((member) => member.name)]),
    mentionNames,
    reactionsByMessage,
    onReaction: (messageId, emoji) => toggleReaction.mutate({ messageId, emoji }),
    pinnedMessageIds,
    onPinMessage: (messageId) => addPin.mutate({ messageId }, { onSuccess: () => showNotice("Pinned to the top of the channel.") }),
    onUnpin: (pinId) => removePin.mutate({ pinId }),
    onOpenPhoto: (url, group) => { const urls = group?.length ? group : [url]; setLightbox({ urls, index: Math.max(0, urls.indexOf(url)) }); },
    onNotice: showNotice,
    threadMedia,
    setThreadMedia,
    threadSeenBy: null,
    onQuickReply: quickReply,
  }), [aiTeam, mentionNames, pinnedMessageIds, reactionsByMessage, showNotice, threadMedia]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = trpc.opsChat.sendMessage.useMutation();
  const teammate = trpc.opsChat.threadTeammate.useMutation();
  const refresh = () => { void utils.opsChat.getThreadReplies.invalidate({ parentId }); onChanged?.(); };
  const submit = () => {
    const media = threadMedia;
    if (!thread?.parent || (!draft.trim() && !media.length) || send.isPending) return;
    send.mutate({ channel, body: draft.trim() || attachmentOnlyBody(media), mediaUrl: media.length ? JSON.stringify(media) : undefined, authorName: callerName || "MIB Team", authorRole: "office", threadParentId: parentId }, {
      onSuccess: () => { setDraft(""); setThreadMedia([]); refresh(); },
      onError: () => showNotice("Message could not be sent. Please try again."),
    });
  };
  const changeTeammate = (name: string, action: "joined" | "left") => {
    if (!thread?.parent || teammate.isPending) return;
    teammate.mutate({ parentId, name, action, authorName: callerName || "MIB Team" }, {
      onSuccess: refresh,
      onError: (error) => showNotice(error.message || `${name} could not be ${action === "joined" ? "added" : "removed"}. Please try again.`),
    });
  };
  return <CommandChatExtrasProvider value={extras}>
    <aside className="bb-board-side ccc-app ccc-widget-app ccc-live" aria-label="Thread">
      <ThreadPanel thread={thread} callerName={callerName} draft={draft} pending={send.isPending} photoMap={photoMap} onDraft={setDraft} onSend={submit} onClose={onClose}
        boardName={boardLabel(channel === "command" ? COMMAND_BOARD_KEY : channel)} aiTeam={aiTeam} onTeammate={changeTeammate} />
      {notice && <div className="ccc-notice" role="status"><CircleDot />{notice}</div>}
    </aside>
    {lightbox && <PhotoLightbox urls={lightbox.urls} index={lightbox.index} onIndex={(index) => setLightbox((current) => current ? { ...current, index } : current)} onClose={() => setLightbox(null)} />}
  </CommandChatExtrasProvider>;
}

function SmsInboxRow({ conversation, onOpen }: { conversation: SmsInboxConversation; onOpen: () => void }) {
  const textHistory = usePreloadTextHistory();
  const name = smsConversationName(conversation);
  const timestamp = smsInboxTimestamp(conversation);
  const preview = conversation.aiSummary?.trim() || conversation.lastMessageText?.trim() || "No message preview available.";
  const time = timestamp && Date.now() - timestamp < 86_400_000 ? formatTime(timestamp) : timestamp ? dateLabel(timestamp) : "";
  return <button type="button" className="ccc-live-sms-row" onClick={onOpen} onPointerEnter={() => textHistory.preload(conversation.id)} onPointerLeave={textHistory.cancel} onFocus={() => textHistory.preload(conversation.id)}>
    {conversation.personType === "team" ? <span className="ccc-live-sms-team-avatar"><img src={customerPortraitFor(name)} alt={`Team portrait illustration for ${name}`} /></span> : <img src={customerPortraitFor(name)} alt={`Client portrait illustration for ${name}`} />}
    <span className="ccc-live-sms-row-copy"><strong>{name}</strong><small>{preview}</small></span>
    <span className="ccc-live-sms-row-meta"><time>{time}</time><i className={conversation.hasUnanswered ? "is-unread" : ""} /></span>
  </button>;
}

function EmailInboxRow({ thread, onOpen }: { thread: EmailInboxThread; onOpen: () => void }) {
  const name = emailThreadName(thread);
  const timestamp = thread.lastMessageAt;
  const time = timestamp && Date.now() - timestamp < 86_400_000 ? formatTime(timestamp) : timestamp ? dateLabel(timestamp) : "";
  const preview = [emailThreadSubject(thread.subject), thread.snippet?.trim()].filter(Boolean).join(" · ") || "No email preview available.";
  return <button type="button" className="ccc-live-sms-row ccc-live-email-row" onClick={onOpen}>
    <img src={customerPortraitFor(name)} alt={`Client portrait illustration for ${name}`} />
    <span className="ccc-live-sms-row-copy"><strong>{name}</strong><small>{preview}</small></span>
    <span className="ccc-live-sms-row-meta"><time>{time}</time><i className={thread.isUnread ? "is-unread" : ""} /></span>
  </button>;
}

/** English line under Spanish texts (owner-approved 2026-12-21): the English of an incoming Spanish text, shown under it.
 *  Asks only when the text looks Spanish, so English texts cost nothing. Display only: nothing is saved or sent. */
function SmsEnglishLine({ text }: { text: string | null | undefined }) {
  const source = (text ?? "").trim().slice(0, SMS_TRANSLATE_MAX_CHARS);
  const spanish = looksSpanish(source);
  const translation = trpc.commandCenter.translateTextToEnglish.useQuery({ text: source || " " }, {
    enabled: spanish, retry: false, throwOnError: false, refetchOnWindowFocus: false, staleTime: Infinity, gcTime: 60 * 60_000,
  });
  if (!spanish) return null;
  if (translation.isLoading) return <span className="ccc-sms-english is-loading" aria-live="polite">Translating…</span>;
  const english = translation.data?.english?.trim();
  if (!english) return null;
  return <span className="ccc-sms-english" lang="en"><b>English</b><span>{english}</span></span>;
}

function TeamSmsFeedMessage({ event, conversation, onOpen }: { event: TeamSmsStreamEvent; conversation?: SmsInboxConversation; onOpen: () => void }) {
  const { body, ts: timestamp } = event;
  // The team's own name (its cleaner profile), the same one the text list and the drawer show.
  const name = conversation ? smsConversationName(conversation) : event.name;
  const boardLook = Boolean(useTaskPopupLook()["data-cct-look"]);
  // Team texts in Command Chat (owner-approved 2026-12-19, look A): the team's portrait, a "Text" tag, the text in a light
  // blue bubble, the number it came from, and Reply, which opens the text drawer.
  if (boardLook) return <BoardDelivered person name={name} photo={customerPortraitFor(name)} time={feedTime(timestamp)} line={renderMessageBody(body)} className="bb-delivered-team bb-team-text"
    tag={<span className="bb-team-text-tag"><MessageSquare aria-hidden="true" />Text</span>}>
    <SmsEnglishLine text={body} />
    {conversation?.leadPhone && <small className="bb-team-text-from">From {displayPhone(conversation.leadPhone)}</small>}
    <div><button type="button" className="bb-feed-button bb-team-text-reply" onClick={onOpen} aria-label={`Reply to ${name}`}><Reply aria-hidden="true" />Reply</button></div>
  </BoardDelivered>;
  return <article className="ccc-group-message ccc-group-message-team ccc-group-message-left ccc-live-team-sms-message"><span className="ccc-group-avatar ccc-group-avatar-team"><Users /></span><div><div className="ccc-message-meta"><strong>{name}</strong><time>{formatTime(timestamp)}</time></div><button type="button" className="ccc-live-team-sms-card" onClick={onOpen} aria-label={`Open and reply to ${name}`}><p>{renderMessageBody(body)}</p><SmsEnglishLine text={body} /><span className="ccc-live-team-reply-hint"><MessageSquare />Reply</span></button><div className="ccc-live-team-sms-reactions" aria-label="Team message reactions"><span><Heart fill="currentColor" /> <b>3</b></span><span><Users /></span></div></div></article>;
}

/** A normal person-written message (not a notice, task card, call card or confirmation), so it can be grouped. */
function isPlainChatMessage(message: ChannelMessage) {
  return message.role !== "system"
    && message.quickAction !== CLAUDE_CUSTOMER_TASK_ACTION
    && message.quickAction !== "announce_booking"
    && !confirmationReplyFromMessage(message)
    && !callHandoffFromMessage(message);
}

/** Boards: the shape of a few cards (picture, name line, two text lines) while the first cards load, in place of a spinner. */
function BoardLoadingCards() {
  return (
    <div className="bb-feedskeleton" role="status" aria-busy="true">
      <span className="sr-only">Loading channel…</span>
      {[0, 1, 2, 3].map((index) => (
        <div className="bb-skelcard" key={index} aria-hidden="true"><span className="bb-skelface" /><span className="bb-skellines"><i /><i /><i /></span></div>
      ))}
    </div>
  );
}

// No whole-board redraw (live board updates, owner-approved 2027-01-02): one card in the feed. It redraws only when something
// it shows changes (its message, reactions, the unread line, who has seen it...); the same card as before, piece for piece.
const NO_REACTIONS: Record<string, { count: number; names: string[] }> = {};
const FeedMessageRow = memo(function FeedMessageRow({ message, unreadAnchor, seenNames, callerName, photoUrl, photoMap, grouped, voiceCallIdentityByVapiId, voiceCallEvidenceByVapiId, mentionPattern, superAlert, reactions, onOpenPhoto, onOpenThread, onReply, onReaction }: {
  message: ChannelMessage; unreadAnchor: boolean; seenNames: string[] | null; callerName: string; photoUrl: string | null; photoMap: Record<string, string | null>; grouped: boolean;
  voiceCallIdentityByVapiId: Map<string, VoiceCallerIdentity>; voiceCallEvidenceByVapiId: Map<string, VoiceCallEvidence>; mentionPattern: RegExp | null; superAlert: boolean;
  reactions: Record<string, { count: number; names: string[] }>; onOpenPhoto: (url: string, group?: string[]) => void; onOpenThread: (messageId: number) => void;
  onReply: (message: ChannelMessage) => void; onReaction: (messageId: number, emoji: string) => void;
}) {
  return <>{unreadAnchor && <UnreadDivider />}<LiveMessage message={message} callerName={callerName} photoUrl={photoUrl} photoMap={photoMap} grouped={grouped} voiceCallIdentityByVapiId={voiceCallIdentityByVapiId} voiceCallEvidenceByVapiId={voiceCallEvidenceByVapiId} mentionPattern={mentionPattern} superAlert={superAlert} reactions={reactions} onOpenPhoto={onOpenPhoto} onThread={() => onOpenThread(message.id)} onReply={() => onReply(message)} onReaction={(emoji) => onReaction(message.id, emoji)} />{seenNames && <SeenByLine names={seenNames} />}</>;
});

const CommandTimelineFeed = memo(function CommandTimelineFeed({ messagesLoading, renderRoute, renderLeadMoment, unreadAnchorId, seenBy, timeline, callerName, photoMap, voiceCallIdentityByVapiId, voiceCallEvidenceByVapiId, mentionPattern, dayDividers = false, loadingCards = false, superAlertMessageIdSet, reactionsByMessage, teamSmsConversations, onOpenPhoto, onOpenThread, onReply, onReaction, onOpenSmsConversation }: {
  messagesLoading: boolean;
  /** Baseboard boards only (smooth boards, owner-approved 2026-12-20): grey card outlines while the first cards load. */
  loadingCards?: boolean;
  /** Baseboard boards only: routing controls under a conversation's newest item. */
  renderRoute?: (entry: CommandTimelineEntry) => ReactNode;
  /** Baseboard Sales board only: a lead waiting on us, as a card from the board's AI lead. */
  renderLeadMoment?: (moment: LeadMoment, ts: number) => ReactNode;
  unreadAnchorId: number | null;
  seenBy: { messageId: number; names: string[] } | null;
  timeline: CommandTimelineEntry[];
  callerName: string;
  photoMap: Record<string, string | null>;
  voiceCallIdentityByVapiId: Map<string, VoiceCallerIdentity>;
  voiceCallEvidenceByVapiId: Map<string, VoiceCallEvidence>;
  mentionPattern: RegExp | null;
  /** Baseboard boards only (owner, 2026-12-18): a "Today" / "Yesterday" / "Wed, Dec 16" divider wherever the day changes. */
  dayDividers?: boolean;
  superAlertMessageIdSet: Set<number>;
  reactionsByMessage: Record<number, Record<string, { count: number; names: string[] }>>;
  teamSmsConversations: Map<number, SmsInboxConversation>;
  onOpenPhoto: (url: string, group?: string[]) => void;
  onOpenThread: (messageId: number) => void;
  onReply: (message: ChannelMessage) => void;
  onReaction: (messageId: number, emoji: string) => void;
  onOpenSmsConversation: (conversation: SmsInboxConversation) => void;
}) {
  if (messagesLoading && loadingCards) return <BoardLoadingCards />;
  if (messagesLoading) return <div className="ccc-live-empty"><Loader2 className="animate-spin" />Loading channel…</div>;
  if (timeline.length === 0) return <div className="ccc-live-empty"><MessageSquare />No messages match this view.</div>;
  // Command Chat polish (owner-approved 2026-12-12): back-to-back messages from one person within 5 minutes share one name and photo.
  const groupedIds = new Set<number>();
  for (let index = 1; index < timeline.length; index += 1) {
    const previous = timeline[index - 1];
    const entry = timeline[index];
    if (previous.kind !== "internal" || entry.kind !== "internal") continue;
    if (dayDividers && easternDay(previous.ts) !== easternDay(entry.ts)) continue;
    if (entry.message.id === unreadAnchorId || seenBy?.messageId === previous.message.id) continue;
    if (superAlertMessageIdSet.has(previous.message.id) || superAlertMessageIdSet.has(entry.message.id)) continue;
    if (!isPlainChatMessage(previous.message) || !isPlainChatMessage(entry.message)) continue;
    // A teammate's call result always shows their name and picture (owner, 2026-12-19: "their regular message format with the picture").
    if (agentCallFromMetadata(entry.message.metadata)) continue;
    // So does every other post by an AI agent (owner, 2026-12-19: "any postings by agents has their picture"; .claude/skills/agent-posts).
    if (aiPostPhoto(entry.message)) continue;
    if (groupsWithPrevious(previous.message, entry.message)) groupedIds.add(entry.message.id);
  }
  const now = Date.now();
  const dividerIds = new Set<string>();
  if (dayDividers) timeline.forEach((entry, index) => { if (index === 0 || easternDay(timeline[index - 1].ts) !== easternDay(entry.ts)) dividerIds.add(String(entry.id)); });
  const dayDivider = (entry: CommandTimelineEntry) => dividerIds.has(String(entry.id)) ? <div className="ccc-day-divider bb-board-day"><span>{boardDayLabel(entry.ts, now)}</span></div> : null;
  return <>{timeline.map((entry) => <Fragment key={entry.id}>{dayDivider(entry)}{entry.kind === "lead-moment" ? <Fragment key={entry.id}>{renderLeadMoment?.(entry.moment, entry.ts)}</Fragment> : entry.kind === "internal" ? <Fragment key={entry.id}><FeedMessageRow message={entry.message} unreadAnchor={entry.message.id === unreadAnchorId} seenNames={seenBy?.messageId === entry.message.id ? seenBy.names : null} callerName={callerName} photoUrl={photoMap[entry.message.from] ?? null} photoMap={photoMap} grouped={groupedIds.has(entry.message.id)} voiceCallIdentityByVapiId={voiceCallIdentityByVapiId} voiceCallEvidenceByVapiId={voiceCallEvidenceByVapiId} mentionPattern={mentionPattern} superAlert={superAlertMessageIdSet.has(entry.message.id)} reactions={reactionsByMessage[entry.message.id] ?? NO_REACTIONS} onOpenPhoto={onOpenPhoto} onOpenThread={onOpenThread} onReply={onReply} onReaction={onReaction} />{renderRoute?.(entry)}</Fragment> : <Fragment key={entry.id}><TeamSmsFeedMessage event={entry.event} conversation={teamSmsConversations.get(entry.event.sessionId)} onOpen={() => { const conversation = teamSmsConversations.get(entry.event.sessionId); if (conversation) onOpenSmsConversation(conversation); }} />{renderRoute?.(entry)}</Fragment>}</Fragment>)}</>;
});


function AwayStatusControl({
  status,
  pending,
  onSetStatus,
}: {
  status: AwayStatus;
  pending: boolean;
  onSetStatus: (status: AwayStatus) => void;
}) {
  const [open, setOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number } | null>(null);
  const controlRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const updateMenuPosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const menuWidth = window.matchMedia("(max-width: 1120px)").matches ? 204 : 218;
    setMenuPosition({
      top: Math.max(8, rect.top - 8),
      left: Math.min(Math.max(8, rect.right - menuWidth), window.innerWidth - menuWidth - 8),
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (!controlRef.current?.contains(event.target as Node) && !menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    updateMenuPosition();
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    window.addEventListener("resize", updateMenuPosition);
    window.addEventListener("scroll", updateMenuPosition, true);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("resize", updateMenuPosition);
      window.removeEventListener("scroll", updateMenuPosition, true);
    };
  }, [open, updateMenuPosition]);

  if (status) return <div className="ccc-live-away-control" ref={controlRef}>
    <button type="button" className="ccc-live-away-trigger is-away" onClick={() => onSetStatus(null)} disabled={pending} aria-label="Mark yourself available">
      {pending ? <Loader2 className="animate-spin" /> : <CircleDot />}<span>I&apos;m Back</span>
    </button>
  </div>;

  return <div className="ccc-live-away-control" ref={controlRef}>
    <button type="button" className="ccc-live-away-trigger" ref={triggerRef} onClick={() => { if (open) { setOpen(false); } else { updateMenuPosition(); setOpen(true); } }} disabled={pending} aria-expanded={open} aria-haspopup="menu">
      {pending ? <Loader2 className="animate-spin" /> : <CircleDot />}<span>Away</span><ChevronDown />
    </button>
    {open && menuPosition && typeof document !== "undefined" && createPortal(<div className="ccc-live-away-menu" ref={menuRef} role="menu" aria-label="Set away status" style={menuPosition}>
      <p>Set status</p>
      {AWAY_STATUSES.map((option) => <button type="button" key={option.key} role="menuitem" className={`ccc-live-away-option tone-${option.tone}`} onClick={() => { setOpen(false); onSetStatus(option.key); }}>
        <span>{option.emoji}</span><div><strong>{option.label}</strong><small>{option.sub}</small></div>
      </button>)}
    </div>, document.body)}
  </div>;
}

const NO_AI_TEAM: readonly AiTeammate[] = [];

const CommandComposer = memo(function CommandComposer({
  channelKey = "command",
  placeholder = "Message the command channel…",
  authorName,
  mentionNames,
  aiTeam = [],
  mentionRequest = null,
  photoMap,
  replyTarget,
  onClearReplyTarget,
  onOptimisticMessage,
  onOutgoingFailure,
  onNotice,
}: {
  /** The chat this typing box posts to: Command Chat, or a Baseboard department board's own chat. */
  channelKey?: string;
  placeholder?: string;
  authorName: string;
  mentionNames: string[];
  /** AI teammates that can be tagged here, listed first (owner, 2026-12-19: Maya on Command Chat). */
  aiTeam?: readonly AiTeammate[];
  /** Clicking an AI teammate's face at the top puts "@Name " in this box. */
  mentionRequest?: { name: string; at: number } | null;
  photoMap: Record<string, string | null>;
  replyTarget: QuoteReplyTarget | null;
  onClearReplyTarget: (messageId?: number) => void;
  onOptimisticMessage: (message: ChannelMessage) => void;
  onOutgoingFailure: (messageId: number) => void;
  onNotice: (message: string) => void;
}) {
  const utils = trpc.useUtils();
  const boardLook = Boolean(useTaskPopupLook()["data-cct-look"]);
  const [draft, setDraft] = useState("");
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionStart, setMentionStart] = useState(0);
  const [attachmentUrls, setAttachmentUrls] = useState<string[]>([]);
  const [recording, setRecording] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recorderChunks = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const previousReplyTargetIdRef = useRef<number | null>(null);
  const autoReplyMentionRef = useRef<{ replyId: number; prefix: string } | null>(null);
  // AI teammates first, then the team (owner-approved demo, 2026-12-19). Without AI teammates the list is as before.
  const mentionGroups = useMemo(
    () => mentionQuery === null ? { ai: [], team: [], all: [] } : mentionOptions(mentionQuery, mentionNames, aiTeam),
    [aiTeam, mentionNames, mentionQuery],
  );
  const mentionSuggestions = mentionGroups.all;
  const uploadPhoto = trpc.opsChat.uploadOpsPhoto.useMutation({ onError: () => onNotice("Photo upload failed. Please try again.") });
  // Command Chat part 2 (owner-approved 2026-12-12): files next to photos, and "Typing…" for the others.
  const uploadFile = trpc.opsChat.uploadChatFile.useMutation({ onError: (error) => onNotice(error.message || "File upload failed. Please try again.") });
  const typing = useTypingSender(channelKey);
  const typingTyped = typing.typed;
  const typingStop = typing.stop;
  const transcribeVoice = trpc.opsChat.transcribeVoiceNote.useMutation({
    onSuccess: (result) => setDraft((value) => [value, result.text].filter(Boolean).join(value ? "\n" : "")),
    onError: () => onNotice("Voice note could not be transcribed."),
  });
  const sendMessage = trpc.opsChat.sendMessage.useMutation();

  useEffect(() => () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  useEffect(() => {
    if (!replyTarget) {
      previousReplyTargetIdRef.current = null;
      return;
    }
    if (previousReplyTargetIdRef.current === replyTarget.id) return;
    previousReplyTargetIdRef.current = replyTarget.id;
    const prefix = `@${replyTarget.author} `;
    setDraft((value) => {
      const priorAutoMention = autoReplyMentionRef.current;
      const withoutPriorAutoMention = priorAutoMention && value.startsWith(priorAutoMention.prefix)
        ? value.slice(priorAutoMention.prefix.length)
        : value;
      if (withoutPriorAutoMention.startsWith(prefix)) {
        autoReplyMentionRef.current = null;
        return withoutPriorAutoMention;
      }
      autoReplyMentionRef.current = { replyId: replyTarget.id, prefix };
      return `${prefix}${withoutPriorAutoMention}`;
    });
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [replyTarget]);

  const cancelReply = useCallback(() => {
    const target = replyTarget;
    const autoReplyMention = autoReplyMentionRef.current;
    if (target && autoReplyMention?.replyId === target.id) {
      setDraft((value) => value.startsWith(autoReplyMention.prefix) ? value.slice(autoReplyMention.prefix.length) : value);
    }
    autoReplyMentionRef.current = null;
    onClearReplyTarget(target?.id);
  }, [onClearReplyTarget, replyTarget]);

  useEffect(() => {
    if (!mentionRequest) return;
    const prefix = `@${mentionRequest.name} `;
    setDraft((value) => value.startsWith(prefix) ? value : `${prefix}${value}`);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      const box = composerRef.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
  }, [mentionRequest]);

  const selectMention = useCallback((name: string) => {
    const selectionEnd = composerRef.current?.selectionStart ?? draft.length;
    const before = draft.slice(0, mentionStart);
    const after = draft.slice(selectionEnd);
    const next = `${before}@${name} ${after}`;
    setDraft(next);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      const cursor = `${before}@${name} `.length;
      composerRef.current?.focus();
      composerRef.current?.setSelectionRange(cursor, cursor);
    });
  }, [draft, mentionStart]);

  const updateMentionQuery = useCallback((value: string, selectionStart: number) => {
    setDraft(value);
    if (value.trim()) typingTyped();
    const before = value.slice(0, selectionStart);
    const match = before.match(/@([\w\s]*)$/);
    if (!match) {
      setMentionQuery(null);
      return;
    }
    setMentionStart(selectionStart - match[0].length);
    setMentionIndex(0);
    setMentionQuery(match[1]);
  }, [typingTyped]);

  const submitMessage = useCallback(() => {
    if (sendMessage.isPending) return;
    const body = draft.trim();
    if (!body && !attachmentUrls.length) return;
    typingStop();
    const sentAttachments = attachmentUrls;
    const sentMediaUrl = sentAttachments.length ? JSON.stringify(sentAttachments) : null;
    const sentAt = Date.now();
    const sentReplyTarget = replyTarget;
    const localMessage: ChannelMessage = {
      id: -sentAt,
      ts: sentAt,
      from: authorName,
      role: "office",
      body: body || attachmentOnlyBody(attachmentUrls),
      mediaUrl: sentMediaUrl,
      quickAction: null,
      metadata: null,
      replyToId: sentReplyTarget?.id ?? null,
      replyToBody: sentReplyTarget?.body ?? null,
      replyToAuthor: sentReplyTarget?.author ?? null,
      threadParentId: null,
      threadParentBody: null,
      threadParentFrom: null,
      replyCount: 0,
    };
    onOptimisticMessage(localMessage);
    setDraft("");
    setAttachmentUrls([]);
    sendMessage.mutate({
      channel: channelKey,
      body: localMessage.body,
      authorName,
      authorRole: "office",
      mediaUrl: sentMediaUrl ?? undefined,
      replyToId: sentReplyTarget?.id,
      replyToBody: sentReplyTarget?.body.slice(0, 512),
      replyToAuthor: sentReplyTarget?.author,
    }, {
      onSuccess: () => {
        if (sentReplyTarget) onClearReplyTarget(sentReplyTarget.id);
        void utils.opsChat.listChannelMessages.invalidate({ channel: channelKey });
        void utils.opsChat.getChannelCounts.invalidate();
      },
      onError: () => {
        onOutgoingFailure(localMessage.id);
        setDraft((current) => current || body);
        setAttachmentUrls((current) => current.length ? current : sentAttachments);
      },
    });
  }, [attachmentUrls, authorName, channelKey, draft, onClearReplyTarget, onOptimisticMessage, onOutgoingFailure, replyTarget, sendMessage, typingStop, utils]);

  const stageImage = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const image = event.target.files?.[0];
    event.target.value = "";
    if (!image) return;
    const problem = chatAttachmentProblem(image);
    if (problem) {
      onNotice(problem);
      return;
    }
    try {
      const dataBase64 = await fileToBase64(image);
      const result = image.type.startsWith("image/")
        ? await uploadPhoto.mutateAsync({ filename: image.name, mimeType: image.type, dataBase64 })
        : await uploadFile.mutateAsync({ filename: image.name, dataBase64 });
      if (!mediaFits([...attachmentUrls, result.url])) {
        onNotice("That's as many attachments as fit in one message. Send the rest in a second message.");
        return;
      }
      setAttachmentUrls((urls) => [...urls, result.url]);
    } catch {
      // The mutation reports its own failure through the notice callback.
    }
  }, [attachmentUrls, onNotice, uploadFile, uploadPhoto]);

  const toggleRecording = useCallback(async () => {
    if (recording) {
      recorderRef.current?.stop();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      onNotice("Voice recording is unavailable in this browser.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      recorderChunks.current = [];
      streamRef.current = stream;
      recorder.addEventListener("dataavailable", (event) => { if (event.data.size) recorderChunks.current.push(event.data); });
      recorder.addEventListener("stop", () => {
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        setRecording(false);
        const blob = new Blob(recorderChunks.current, { type: recorder.mimeType || "audio/webm" });
        void blobToBase64(blob).then((dataBase64) => transcribeVoice.mutate({ dataBase64, mimeType: blob.type || "audio/webm" }));
      });
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      onNotice("Microphone access was not granted.");
    }
  }, [onNotice, recording, transcribeVoice]);

  return <div className="ccc-composer">
    {mentionQuery !== null && mentionSuggestions.length > 0 && (boardLook
      // Baseboard boards (owner-approved demo, 2026-12-19): a light card that matches the board, AI team first with their
      // job on the right, then the team; the selected row is soft green.
      ? <div className="ccc-live-mention-picker bb-mention-picker" role="listbox" aria-label="Tag someone">
        {mentionGroups.ai.length > 0 && <div className="bb-mention-group">AI team</div>}
        {mentionGroups.ai.map((member, index) => <button type="button" role="option" aria-selected={index === mentionIndex} className={index === mentionIndex ? "active" : ""} key={`ai-${member.name}`} onMouseDown={(event) => { event.preventDefault(); selectMention(member.name); }}><span className="bb-mention-avatar is-ai"><img src={member.photo} alt="" /><i><AiSpark /></i></span><span>{member.name}</span><small>{member.role}</small></button>)}
        {mentionGroups.team.length > 0 && <div className="bb-mention-group">Team</div>}
        {mentionGroups.team.map((name, teamIndex) => { const index = mentionGroups.ai.length + teamIndex; return <button type="button" role="option" aria-selected={index === mentionIndex} className={index === mentionIndex ? "active" : ""} key={name} onMouseDown={(event) => { event.preventDefault(); selectMention(name); }}><Avatar name={name} photoUrl={photoMap[name] ?? null} className="bb-mention-avatar" /><span>{name}</span><small>@{name}</small></button>; })}
        <div className="bb-mention-keys" aria-hidden="true"><span><kbd>↑</kbd> <kbd>↓</kbd> move</span><span><kbd>Enter</kbd> tag</span><span><kbd>Esc</kbd> close</span></div>
      </div>
      : <div className="ccc-live-mention-picker" role="listbox" aria-label="Mention a team member">{mentionSuggestions.map((name, index) => <button type="button" role="option" aria-selected={index === mentionIndex} className={index === mentionIndex ? "active" : ""} key={name} onMouseDown={(event) => { event.preventDefault(); selectMention(name); }}><Avatar name={name} photoUrl={photoMap[name] ?? null} /><span>{name}</span><small>@{name}</small></button>)}</div>)}
    <div className="ccc-live-composer-body">
      {replyTarget && (boardLook
        // Baseboard boards (owner, 2026-12-18: "maybe it could be a picture of krystle ... make it cool"): a light card with
        // the person's photo above the typing line. Same reply and cancel as before.
        ? <div className="ccc-live-reply-preview is-board"><span className="ccc-live-reply-photo">{photoMap[replyTarget.author] ? <img src={photoMap[replyTarget.author]!} alt="" /> : initials(replyTarget.author)}</span><div><strong><small>Replying to</small> {replyTarget.author}</strong><p>{replyTarget.body}</p></div><button type="button" onClick={cancelReply} aria-label="Cancel quoted reply"><X /></button></div>
        : <div className="ccc-live-reply-preview"><span><MessageSquare /></span><div><strong>Replying to @{replyTarget.author}</strong><p>{replyTarget.body}</p></div><button type="button" onClick={cancelReply} aria-label="Cancel quoted reply"><X /></button></div>)}
      {attachmentUrls.length > 0 && <div className="ccc-live-attachments">{attachmentUrls.map((url) => <PendingAttachment key={url} url={url} displayUrl={commandAttachmentUrl} onRemove={() => setAttachmentUrls((urls) => urls.filter((item) => item !== url))} />)}</div>}
      <textarea ref={composerRef} value={draft} onChange={(event) => updateMentionQuery(event.target.value, event.target.selectionStart ?? event.target.value.length)} onKeyDown={(event) => { if (mentionQuery !== null && mentionSuggestions.length > 0) { if (event.key === "ArrowDown") { event.preventDefault(); setMentionIndex((index) => Math.min(index + 1, mentionSuggestions.length - 1)); return; } if (event.key === "ArrowUp") { event.preventDefault(); setMentionIndex((index) => Math.max(index - 1, 0)); return; } if (event.key === "Tab" || (boardLook && event.key === "Enter" && !event.shiftKey)) { event.preventDefault(); selectMention(mentionSuggestions[mentionIndex]); return; } if (event.key === "Escape") { event.preventDefault(); setMentionQuery(null); return; } } if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); setMentionQuery(null); submitMessage(); } }} placeholder={recording ? "Recording voice note…" : placeholder} />
      <div className="ccc-composer-tools"><span><button type="button" aria-label="Attach photo or file" disabled={uploadPhoto.isPending || uploadFile.isPending} onClick={() => fileInputRef.current?.click()}>{uploadPhoto.isPending || uploadFile.isPending ? <Loader2 className="animate-spin" /> : <Paperclip />}</button><button type="button" aria-label={recording ? "Stop voice recording" : "Record voice note"} disabled={transcribeVoice.isPending} onClick={() => void toggleRecording()}>{recording ? <span className="ccc-live-recording" /> : transcribeVoice.isPending ? <Loader2 className="animate-spin" /> : <Mic />}</button><button type="button" aria-label="Add check mark" onClick={() => setDraft((value) => `${value}${value ? " " : ""}✅`)}><Check /></button></span><button type="button" className="ccc-send" disabled={sendMessage.isPending || (!draft.trim() && !attachmentUrls.length)} onClick={submitMessage}>{sendMessage.isPending ? <Loader2 className="animate-spin" /> : <Send />}Send</button></div>
    </div>
    <input ref={fileInputRef} type="file" accept={CHAT_ATTACH_ACCEPT} className="ccc-live-file-input" onChange={(event) => void stageImage(event)} />
  </div>;
});

function ExactEmailWorkspaceOverlay({ threadId, onClose }: { threadId: string; onClose: () => void }) {
  return <div className="ccc-live-email-workspace-backdrop" role="presentation" onMouseDown={onClose}>
    <section className="ccc-live-email-workspace-modal" role="dialog" aria-modal="true" aria-label="Email conversation" onMouseDown={(event) => event.stopPropagation()}>
      <CommandChatEmailDetail key={threadId} initialThreadId={threadId} onCloseDetail={onClose} detailOnly />
    </section>
  </div>;
}

function SmsMediaTile({ url, label, onOpen }: { url: string; label: string; onOpen?: () => void }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return <a className="ccc-live-sms-media-missing" href={url} target="_blank" rel="noreferrer"><ImageOff aria-hidden="true" /><span><b>{smsMediaIsVideo(url) ? "Video" : "Photo"} unavailable</b><small>Open original</small></span></a>;
  }
  if (smsMediaIsVideo(url)) {
    return <video className="ccc-live-sms-media-video" controls preload="metadata" src={smsMediaDisplayUrl(url)} aria-label={label} onError={() => setFailed(true)}>Your browser cannot play this video.</video>;
  }
  return <button type="button" className="ccc-live-sms-media-photo" onClick={onOpen} aria-label={`Open ${label.toLowerCase()}`} title="Click to enlarge">
    <img src={smsMediaDisplayUrl(url)} alt={label} loading="lazy" decoding="async" onError={() => setFailed(true)} />
  </button>;
}

// The pictures of one text, under its words: one large photo, or a neat grid for several. Videos play in place.
function SmsMessageMedia({ urls, onOpenPhoto }: { urls: string[]; onOpenPhoto: (viewer: { urls: string[]; index: number }) => void }) {
  const photos = urls.filter(url => !smsMediaIsVideo(url));
  return <div className={`ccc-live-sms-media is-count-${Math.min(urls.length, 4)}`} aria-label={urls.length === 1 ? "1 attachment" : `${urls.length} attachments`}>
    {urls.map(url => {
      const photoIndex = photos.indexOf(url);
      const label = smsMediaIsVideo(url) ? "Video sent by text" : photos.length > 1 ? `Photo ${photoIndex + 1} of ${photos.length}` : "Photo sent by text";
      return <SmsMediaTile key={url} url={url} label={label} onOpen={() => onOpenPhoto({ urls: photos, index: photoIndex })} />;
    })}
  </div>;
}

// Full-screen photo viewer: previous/next, "2 of 4", arrow keys, Escape, and the original picture.
function SmsPhotoViewer({ viewer, onChange, onClose }: { viewer: { urls: string[]; index: number }; onChange: (index: number) => void; onClose: () => void }) {
  const { urls, index } = viewer;
  const closeRef = useRef<HTMLButtonElement>(null);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const latest = useRef({ index, count: urls.length, onChange, onClose });
  latest.current = { index, count: urls.length, onChange, onClose };
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      const { index: current, count, onChange: change, onClose: close } = latest.current;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
      else if (event.key === "ArrowLeft" && current > 0) { event.preventDefault(); change(current - 1); }
      else if (event.key === "ArrowRight" && current < count - 1) { event.preventDefault(); change(current + 1); }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => { window.removeEventListener("keydown", onKeyDown, true); opener?.focus(); };
  }, []);
  const url = urls[index];
  if (!url) return null;
  // Rendered outside the drawer; clicks must not reach the drawer's own close-on-outside-click.
  return createPortal(<div className="ccc-live-sms-photo-viewer" role="dialog" aria-modal="true" aria-label="Photo viewer"
    onMouseDown={(event) => { event.stopPropagation(); if (event.target === event.currentTarget) onClose(); }}>
    {brokenUrl === url
      ? <a className="ccc-live-sms-photo-viewer-missing" href={url} target="_blank" rel="noreferrer"><ImageOff aria-hidden="true" /><b>Photo unavailable</b><small>Open original</small></a>
      : <img key={url} src={smsMediaDisplayUrl(url)} alt={urls.length > 1 ? `Photo ${index + 1} of ${urls.length}` : "Photo sent by text"} onError={() => setBrokenUrl(url)} />}
    <div className="ccc-live-sms-photo-viewer-bar">
      {urls.length > 1 && <span aria-live="polite">{index + 1} of {urls.length}</span>}
      <a href={url} target="_blank" rel="noreferrer" aria-label="Open original photo" title="Open original"><ExternalLink /></a>
      <button ref={closeRef} type="button" aria-label="Close photo" title="Close (Esc)" onClick={onClose}><X /></button>
    </div>
    {index > 0 && <button type="button" className="ccc-live-sms-photo-viewer-previous" aria-label="Previous photo" onClick={() => onChange(index - 1)}><ChevronLeft /></button>}
    {index < urls.length - 1 && <button type="button" className="ccc-live-sms-photo-viewer-next" aria-label="Next photo" onClick={() => onChange(index + 1)}><ChevronRight /></button>}
  </div>, document.body);
}

export function SmsConversationDrawer({ conversation, conversations, callerName, callerPhotoUrl, photoMap, businessDate, leadCardPhone, leadDraft, leadCardSnapshot, lead, onNotice, onOpenLeadDetails, onSessionResolved, onClose }: { conversation: SmsInboxConversation; conversations: SmsInboxConversation[]; callerName: string; callerPhotoUrl: string | null; photoMap: Record<string, string | null>; businessDate: string; leadCardPhone?: string | null; leadDraft?: { scenario: string; jobContext: string } | null; leadCardSnapshot?: CommandLead | null; lead: CommandLead | null; onNotice: (message: string) => void; onOpenLeadDetails: (lead: CommandLead) => void; onSessionResolved: (sessionId: number) => void; onClose: () => void }) {
  // Owner, 2026-12-26: a sent text with no saved sender shows this, never the name of the person looking at it.
  const UNNAMED_SMS_SENDER = "MIB Team";
  // Only explicit, verified Use reply selects assistance. No text/history inference.
  function createSmsDraftAttributionController() {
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
  const utils = trpc.useUtils();
  const isTeamConversation = conversation.personType === "team";
  const contextPhone = conversation.leadPhone || "0000000";
  const [draft, setDraft] = useState("");
  // Owner, 2026-12-02: the AI switch beside the typing box.
  const instinctPausePhone = isTeamConversation ? null : (leadCardPhone || conversation.leadPhone || null);
  const smsDraftAttributionRef = useRef<ReturnType<typeof createSmsDraftAttributionController> | null>(null);
  if (!smsDraftAttributionRef.current) smsDraftAttributionRef.current = createSmsDraftAttributionController();
  const smsDraftAttribution = smsDraftAttributionRef.current;
  const [confirmedOutgoing, setConfirmedOutgoing] = useState<SmsInboxMessage[]>([]);
  // Instant send (owner-approved 2026-12-22): texts on their way ("Sending…") or not sent, per conversation.
  const [sends, setSends] = useState<SentText[]>([]);
  const [smsPhotoViewer, setSmsPhotoViewer] = useState<{ urls: string[]; index: number } | null>(null);
  useEffect(() => { setSmsPhotoViewer(null); }, [conversation.id]);
  const [quoteAssistantOpen, setQuoteAssistantOpen] = useState(false);
  const [quoteAssistantFields, setQuoteAssistantFields] = useState<QuoteAssistantFields | null>(null);
  const [quoteAssistantMissing, setQuoteAssistantMissing] = useState<string[]>([]);
  const [quoteAssistantPrice, setQuoteAssistantPrice] = useState<number | null>(null);
  const [quoteAssistantError, setQuoteAssistantError] = useState("");
  const messageListRef = useRef<HTMLDivElement>(null);
  const smsComposerRef = useRef<HTMLTextAreaElement>(null);
  const initialBottomScrollDone = useRef(false);
  const scrollAfterSendRef = useRef(false);
  const [claudeDraftPending, setClaudeDraftPending] = useState(false);
  const [claudeDraft, setClaudeDraft] = useState<{ result: (ClaudeSmsAlternativeResult & { kind: "sms_reply" }) | ClaudeInitialLeadResult; scopeKey: string; epoch: number } | null>(null);
  const [claudeDraftError, setClaudeDraftError] = useState("");
  const claudeDraftBusyRef = useRef<ClaudeSmsAlternativeGenerateInput | ClaudeInitialLeadInput | null>(null);
  const claudeDraftScopeRef = useRef({ key: "", epoch: 0 });
  const claudeInvalidatedPendingRef = useRef(false);
  const claudeDraftMountedRef = useRef(true);
  const { data: detail, isLoading: historyLoading, isError: historyError } = trpc.leads.getCsConversation.useQuery(
    { sessionId: conversation.id },
    // Instant texts (owner-approved 2026-12-22): fetched on its own so it never waits for the profile lookups, and kept
    // for 30 minutes so opening it again shows at once while it refreshes (same as TEXT_HISTORY_OPTIONS in textHistory.ts).
    { enabled: conversation.id > 0, staleTime: 0, refetchOnWindowFocus: false, refetchInterval: 30_000, gcTime: 30 * 60_000, trpc: { context: { batch: "none" } } },
  );
  // Native intro-only sessions may be absent from the inbox. Read their saved
  // history for display only; keep the existing draft/send conversation identity.
  const thumbtackHistorySessionId = conversation.id === 0 && leadCardSnapshot?.sourceLabel === "Thumbtack"
    && Boolean(leadCardSnapshot.negotiationId) && leadCardSnapshot.sessionId !== null
    && Number.isSafeInteger(leadCardSnapshot.sessionId) && leadCardSnapshot.sessionId > 0
    && normalizedLeadPhone(leadCardSnapshot.phone).length === 10
    && normalizedLeadPhone(leadCardSnapshot.phone) === normalizedLeadPhone(leadCardPhone ?? null)
    && normalizedLeadPhone(leadCardSnapshot.phone) === normalizedLeadPhone(conversation.leadPhone)
    ? leadCardSnapshot.sessionId : 0;
  const { data: thumbtackHistory, isLoading: thumbtackHistoryLoading, isError: thumbtackHistoryError } = trpc.leads.getCsConversation.useQuery(
    { sessionId: thumbtackHistorySessionId },
    { enabled: thumbtackHistorySessionId > 0, staleTime: 0, refetchOnWindowFocus: false },
  );
  const verifiedThumbtackHistory = thumbtackHistorySessionId > 0 && thumbtackHistory?.sessionId === thumbtackHistorySessionId
    && normalizedLeadPhone(thumbtackHistory.leadPhone) === normalizedLeadPhone(leadCardPhone ?? null)
    ? thumbtackHistory : null;
  const displayHistoryLoading = thumbtackHistorySessionId > 0 ? thumbtackHistoryLoading : historyLoading;
  const displayHistoryError = thumbtackHistorySessionId > 0 ? thumbtackHistoryError : historyError;
  const { data: clientProfile } = trpc.leadflowJobs.customerProfile.useQuery(
    { phone: contextPhone },
    { enabled: !isTeamConversation && Boolean(conversation.leadPhone), staleTime: 30_000, refetchOnWindowFocus: false, refetchInterval: 60_000 },
  );
  // Today's cleaning in the header (owner, 2026-12-02): the team's live status, the ETA while on the way, and the cleaning time. Today only.
  const todayVisit = !isTeamConversation && clientProfile?.upcoming?.date === businessDate ? clientProfile.upcoming : null;
  const todayLine = todayVisit ? [
    teamRouteStatusLabel(todayVisit.jobStatus),
    teamRouteEtaLabel(todayVisit.jobStatus, todayVisit.etaTimestamp),
    todayVisit.serviceDateTime == null || ["arrived", "in_progress", "completed", "issue_at_property"].includes(todayVisit.jobStatus ?? "") ? null : scheduleTimeLabel(todayVisit.serviceDateTime),
  ].filter(Boolean).join(" · ") : null;
  const { data: teamIdentity } = trpc.leadflowJobs.teamIdentityByPhone.useQuery(
    { phone: contextPhone },
    { enabled: isTeamConversation && Boolean(conversation.leadPhone), staleTime: 5 * 60_000, refetchOnWindowFocus: false },
  );
  // Today's schedule card (owner, 2026-12-12): the team's own appointments, by the same rule as the team's portal (each
  // appointment's own team; an Unassigned appointment is nobody's), in time order. Not the Schedule page's placements.
  const { data: teamDay } = trpc.leadflowJobs.teamDayRoute.useQuery(
    { cleanerProfileId: teamIdentity?.id ?? 0, date: businessDate },
    { enabled: isTeamConversation && teamIdentity?.launch27TeamId != null && (teamIdentity?.id ?? 0) > 0, staleTime: 30_000, refetchOnWindowFocus: false, refetchInterval: 60_000 },
  );
  const name = smsConversationName(conversation);
  const activeScheduleTeam = teamDay ? { name: teamDay.teamName ?? teamIdentity?.name ?? name } : null;
  const teamRoute = teamDay?.jobs ?? [];
  const messages = useMemo(() => {
    let parsed: SmsInboxMessage[] = [];
    try { parsed = JSON.parse(detail?.messageHistory ?? "[]") as SmsInboxMessage[]; } catch { parsed = []; }
    // A text that is only a photo has no words; it is kept so its picture shows (owner-approved 2026-12-12).
    const persisted = parsed.filter((message) => Boolean(message.content?.trim()) || smsMessageMedia(message).length > 0);
    const notYetPersisted = confirmedOutgoing.filter((outgoing) => !persisted.some((message) =>
      message.role === outgoing.role && message.content === outgoing.content && Math.abs((message.ts ?? 0) - (outgoing.ts ?? 0)) < 15_000,
    ));
    return [...persisted, ...notYetPersisted].sort((left, right) => (left.ts ?? 0) - (right.ts ?? 0));
  }, [confirmedOutgoing, detail?.messageHistory]);
  const displayMessages = useMemo(() => {
    if (!verifiedThumbtackHistory) return messages;
    try {
      const parsed: unknown = JSON.parse(verifiedThumbtackHistory.messageHistory ?? "[]");
      if (!Array.isArray(parsed)) return messages;
      const persisted = (parsed as SmsInboxMessage[]).filter((message) => Boolean(message.content?.trim()) || smsMessageMedia(message).length > 0);
      const notYetPersisted = messages.filter((outgoing) => !persisted.some((message) =>
        message.role === outgoing.role && message.content === outgoing.content && Math.abs((message.ts ?? 0) - (outgoing.ts ?? 0)) < 15_000,
      ));
      return [...persisted, ...notYetPersisted].sort((left, right) => (left.ts ?? 0) - (right.ts ?? 0));
    } catch { return messages; }
  }, [messages, verifiedThumbtackHistory?.messageHistory]);
  const smsTaskAnchors = useMemo(() => {
    if (detail?.sessionId !== conversation.id) return [];
    try {
      const history: unknown = JSON.parse(detail.messageHistory);
      if (!Array.isArray(history)) return [];
      const savedIds = new Set(customerSmsTaskMessageAnchors(history).filter((id): id is string => id !== null));
      return customerSmsTaskMessageAnchors(messages).map(id => id !== null && savedIds.has(id) ? id : null);
    } catch { return []; }
  }, [conversation.id, detail?.sessionId, detail?.messageHistory, messages]);
  // The Claude reply helper reads the same last five worded texts as before photos were shown.
  const smsConversationContext = useMemo(() => messages.filter((message) => Boolean(message.content?.trim())).slice(-5)
    .map((message) => `${message.role === "user" ? "Customer" : "Agent"}: ${message.content}`)
    .join("\n"), [messages]);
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
  const liveClaudeConversation = conversations.find((item) => item.id === conversation.id) ?? conversation;
  const claudeReceivingPhoneNumberId = liveClaudeConversation.lastInboundPhoneNumberId ?? conversation.lastInboundPhoneNumberId;
  const claudeSenderPhoneNumberId = getCsInboxReplyPhoneNumberIdForSelectedConversation(conversation, conversations);
  // This scope deliberately excludes incoming turns/history: edits to a selected
  // draft remain assisted until the customer/phone/receiving line changes.
  const smsDraftTargetKey = JSON.stringify([conversation.id, conversation.personType,
    normalizedLeadPhone(conversation.leadPhone), normalizedLeadPhone(leadCardPhone ?? null),
    normalizedLeadPhone(liveClaudeConversation.leadPhone), normalizedLeadPhone(detail?.leadPhone ?? conversation.leadPhone),
    detail?.sessionId ?? conversation.id, claudeReceivingPhoneNumberId, claudeSenderPhoneNumberId]);
  smsDraftAttribution.target(smsDraftTargetKey);
  const claudeInitialLeadMode = !isTeamConversation && conversation.id >= 0 && Boolean(leadCardPhone && leadCardSnapshot);
  const smsComposerIdentityKey = JSON.stringify([conversation.id, conversation.personType,
    normalizedLeadPhone(leadCardPhone || conversation.leadPhone), leadCardSnapshot?.id ?? null]);
  const claudeInitialConversationVerified = conversation.id > 0 && detail?.sessionId === conversation.id
    && normalizedLeadPhone(conversation.leadPhone) === normalizedLeadPhone(leadCardPhone ?? null)
    && normalizedLeadPhone(detail.leadPhone) === normalizedLeadPhone(leadCardPhone ?? null);
  const claudeInitialSessionId = claudeInitialConversationVerified ? conversation.id : 0;
  const claudeInitialPhoneMismatch = claudeInitialLeadMode && detail?.sessionId === conversation.id
    && normalizedLeadPhone(detail.leadPhone) !== normalizedLeadPhone(leadCardPhone ?? null);
  const claudeLeadFacts: ClaudeInitialLeadFacts | null = leadCardSnapshot ? {
    name: leadCardSnapshot.name, serviceType: leadCardSnapshot.serviceType, category: leadCardSnapshot.category,
    address: leadCardSnapshot.address, location: leadCardSnapshot.location, requestedDates: leadCardSnapshot.requestedDates,
    bedrooms: leadCardSnapshot.bedrooms, bathrooms: leadCardSnapshot.bathrooms, homeSize: leadCardSnapshot.homeSize,
    rooms: leadCardSnapshot.rooms ?? null, propertyType: leadCardSnapshot.propertyType ?? null, frequency: leadCardSnapshot.frequency,
    extras: leadCardSnapshot.extras, pets: leadCardSnapshot.pets, description: leadCardSnapshot.description,
    summary: leadCardSnapshot.summary ?? null, travelPreferences: leadCardSnapshot.travelPreferences,
    proposedTimes: leadCardSnapshot.proposedTimes, nativeDetails: leadCardSnapshot.nativeDetails,
  } : null;
  const claudeOriginalConversation = useMemo(() => {
    try {
      const saved: unknown = JSON.parse(claudeInitialLeadMode && !claudeInitialConversationVerified ? "[]" : detail?.messageHistory ?? "[]");
      return Array.isArray(saved) ? saved : claudeInitialLeadMode ? [] : null;
    } catch { return claudeInitialLeadMode ? [] : null; }
  }, [claudeInitialLeadMode, claudeInitialConversationVerified, detail?.messageHistory]);
  const claudeOrdinaryDraftVisible = !isTeamConversation && conversation.id > 0 && !leadCardPhone;
  const claudeOrdinaryDraftEligible = claudeOrdinaryDraftVisible && detail?.sessionId === conversation.id
    && detail?.leadPhone === conversation.leadPhone && Boolean(claudeInbound)
    && typeof claudeReceivingPhoneNumberId === "string" && Boolean(claudeReceivingPhoneNumberId.trim())
    && claudeReceivingPhoneNumberId === claudeSenderPhoneNumberId
    && !(liveClaudeConversation.lastSenderRole === "user" && (
      (liveClaudeConversation.lastMessageTs != null && claudeInbound?.ts != null && liveClaudeConversation.lastMessageTs > claudeInbound.ts)
      || (liveClaudeConversation.lastMessageText != null && liveClaudeConversation.lastMessageText !== claudeInbound?.content?.slice(0, 255))));
  const claudeDraftVisible = claudeInitialLeadMode || claudeOrdinaryDraftVisible;
  const claudeDraftEligible = claudeInitialLeadMode ? Boolean(claudeLeadFacts && claudeOriginalConversation)
    : claudeOrdinaryDraftEligible;
  // Bind to request identity/context, not poll-only bookkeeping, full card
  // status, JSON formatting, or older sibling turns in ordinary SMS responses.
  const claudeScopeKey = JSON.stringify([conversation.id, normalizedLeadPhone(conversation.leadPhone), conversation.personType,
    normalizedLeadPhone(leadCardPhone ?? null), claudeInitialLeadMode, claudeDraftEligible,
    claudeReceivingPhoneNumberId, claudeSenderPhoneNumberId,
    claudeInitialLeadMode ? [leadCardSnapshot?.id, claudeInitialSessionId, claudeOriginalConversation, leadDraft, claudeLeadFacts, name]
      : [detail?.sessionId, normalizedLeadPhone(detail?.leadPhone ?? null), claudeInbound, claudeReceivingPhoneNumberId,
        claudeSenderPhoneNumberId, liveClaudeConversation.lastMessageTs, liveClaudeConversation.lastMessageText, liveClaudeConversation.lastSenderRole]]);
  // Invalidate synchronously, before effects, so a late response or old button
  // callback cannot use a draft after switching customer, line, or incoming turn.
  if (claudeDraftScopeRef.current.key !== claudeScopeKey) {
    if (claudeDraftBusyRef.current) claudeInvalidatedPendingRef.current = true;
    claudeDraftScopeRef.current = { key: claudeScopeKey, epoch: claudeDraftScopeRef.current.epoch + 1 };
  }
  const claudeDraftScope = claudeDraftScopeRef.current;
  const claudeAlternative = trpc.madison.claudeAlternative.generate.useMutation();
  const claudeInitialLeadAlternative = trpc.madison.claudeAlternative.generateInitialLead.useMutation();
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
    if (claudeInitialLeadMode) {
      const parsed = claudeInitialLeadInputSchema.safeParse({ sessionId: claudeInitialSessionId, customerPhone: leadCardPhone,
        requestId: crypto.randomUUID(), leadDetails: claudeLeadFacts, originalConversation: claudeOriginalConversation,
        draftRequest: { conversationContext: claudeInitialConversationVerified ? smsConversationContext : "", customerName: name,
          jobContext: leadDraft?.jobContext ?? "", scenario: leadDraft?.scenario ?? "" } });
      if (!parsed.success) {
        setClaudeDraftError("Claude could not read this lead's details. Your reply is unchanged.");
        return;
      }
      const request = parsed.data;
      const isCurrent = () => claudeDraftMountedRef.current && claudeDraftScopeRef.current === claudeDraftScope
        && claudeDraftBusyRef.current === request;
      claudeDraftBusyRef.current = request;
      setClaudeDraftPending(true);
      setClaudeDraft(null);
      setClaudeDraftError("");
      try {
        const response = claudeInitialLeadResultSchema.safeParse(await claudeInitialLeadAlternative.mutateAsync(request));
        if (!isCurrent()) return;
        if (!response.success || response.data.requestId !== request.requestId || response.data.sessionId !== request.sessionId
          || normalizedLeadPhone(response.data.customerPhone) !== normalizedLeadPhone(request.customerPhone)
          || !response.data.replyText.trim()) {
          setClaudeDraftError("Claude draft could not be verified. Your reply is unchanged.");
          return;
        }
        setClaudeDraft({ result: response.data, scopeKey: claudeDraftScope.key, epoch: claudeDraftScope.epoch });
      } catch {
        if (isCurrent()) setClaudeDraftError("Claude draft is unavailable. You can continue with your reply.");
      } finally {
        if (claudeDraftBusyRef.current === request) {
          claudeDraftBusyRef.current = null;
          if (claudeDraftMountedRef.current) setClaudeDraftPending(false);
        }
      }
      return;
    }
    const parsed = claudeSmsAlternativeGenerateInputSchema.safeParse({ sessionId: conversation.id,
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
    && (currentClaudeDraft.kind === "initial_lead"
    ? claudeInitialLeadMode && currentClaudeDraft.sessionId === claudeInitialSessionId
      && normalizedLeadPhone(currentClaudeDraft.customerPhone) === normalizedLeadPhone(leadCardPhone ?? null)
    : !claudeInitialLeadMode && currentClaudeDraft.sessionId === conversation.id && currentClaudeDraft.providerMessageId === claudeInbound?.providerMessageId
    && currentClaudeDraft.receivingPhoneNumberId === claudeReceivingPhoneNumberId
    && currentClaudeDraft.receivingPhoneNumberId === claudeSenderPhoneNumberId));
  const useClaudeReply = () => {
    if (!allowClaudeUse || !currentClaudeDraft || claudeDraftBusyRef.current
      || claudeDraftScopeRef.current !== claudeDraftScope
      || (currentClaudeDraft.kind === "sms_reply"
        && currentClaudeDraft.receivingPhoneNumberId !== getCsInboxReplyPhoneNumberIdForSelectedConversation(conversation, conversations))) return;
    smsDraftAttribution.select({ requestId: currentClaudeDraft.requestId, kind: currentClaudeDraft.kind }, smsDraftTargetKey);
    setDraft(currentClaudeDraft.replyText);
    setClaudeDraft(null);
    smsComposerRef.current?.focus();
  };
  const prepareQuoteAssistant = trpc.commandCenter.prepareQuoteAssistant.useMutation({
    onSuccess: (result) => {
      setQuoteAssistantFields({ ...result.quoteInputs, condition: result.quoteInputs.condition ?? 5 });
      setQuoteAssistantMissing(result.missing);
      setQuoteAssistantPrice(result.priceDollars);
      setQuoteAssistantError("");
      setQuoteAssistantOpen(true);
    },
    onError: (error) => setQuoteAssistantError(error.message || "Quote details could not be prepared."),
  });
  const createQuoteAssistant = trpc.bookingFunnel.createCustomerLink.useMutation({
    onSuccess: (result) => {
      const selectedExtras = quoteAssistantFields?.extras ?? [];
      const extras = selectedExtras.length
        ? selectedExtras.map((extra) => `${QUOTE_EXTRA_ICONS[extra.id] ?? "✨"} ${extra.quantity > 1 ? `${extra.quantity} × ` : ""}${QUOTE_EXTRA_OPTIONS.find(([id]) => id === extra.id)?.[1] ?? extra.id}`).join("\n")
        : "No add-ons selected";
      const serviceType = quoteAssistantFields?.serviceType ?? "Home cleaning";
      const bedrooms = quoteAssistantFields?.bedrooms ?? "your";
      const bathrooms = quoteAssistantFields?.bathrooms ?? "home";
      const quoteUrl = result.urlPath.startsWith("http") ? result.urlPath : `${window.location.origin}${result.urlPath}`;
      const bedroomCount = bedrooms.match(/\d+/)?.[0] ?? bedrooms;
      const homeType = quoteHomeType(lead?.propertyType || null).toLowerCase();
      const serviceLabel = serviceType.toLowerCase().replace("move-in / move-out cleaning", "move-out cleaning");
      const quoteMessage = `Hey ${firstName(name)}! 👋 Madison from Maids in Black here. I put together your quote.\n\nHere’s what your ${serviceLabel} quote includes:\n\n🧼 Full ${serviceLabel}\n🏠 ${bedroomCount}-bedroom ${homeType}\n${extras}\n✅ Background-checked and insured team\n\nYour first-cleaning quote is $${(result.firstCleaningTotalCents / 100).toFixed(0)}. You can review the details and choose your time here:\n${quoteUrl}`;
      smsDraftAttribution.clear();
      setDraft(quoteMessage);
      setQuoteAssistantOpen(false);
      setQuoteAssistantError("");
      onNotice("Quote created and added to the SMS composer for review.");
    },
    onError: (error) => setQuoteAssistantError(error.message || "Quote link could not be created."),
  });
  const openQuoteAssistant = useCallback(() => {
    setQuoteAssistantError("");
    prepareQuoteAssistant.mutate({ conversationContext: smsConversationContext, leadFacts: quoteAssistantLeadFacts(lead) });
  }, [lead, prepareQuoteAssistant, smsConversationContext]);
  const resizeSmsComposer = useCallback((composer: HTMLTextAreaElement) => {
    composer.style.height = "auto";
    composer.style.height = `${Math.min(composer.scrollHeight, 240)}px`;
  }, []);
  useEffect(() => {
    smsDraftAttribution.clear();
    setDraft("");
    setQuoteAssistantOpen(false);
    setQuoteAssistantFields(null);
    setQuoteAssistantMissing([]);
    setQuoteAssistantPrice(null);
    setQuoteAssistantError("");
    setConfirmedOutgoing([]);
    initialBottomScrollDone.current = false;
    scrollAfterSendRef.current = false;
  }, [smsComposerIdentityKey]);
  useEffect(() => {
    if (smsComposerRef.current) resizeSmsComposer(smsComposerRef.current);
  }, [draft, resizeSmsComposer]);
  useEffect(() => {
    if (!(detail || verifiedThumbtackHistory) || (initialBottomScrollDone.current && !scrollAfterSendRef.current)) return;
    const animationFrame = requestAnimationFrame(() => {
      if (!messageListRef.current) return;
      messageListRef.current.scrollTop = messageListRef.current.scrollHeight;
      initialBottomScrollDone.current = true;
      scrollAfterSendRef.current = false;
    });
    return () => cancelAnimationFrame(animationFrame);
  }, [conversation.id, detail, verifiedThumbtackHistory, displayMessages.length]);
  // Instant send (owner-approved 2026-12-22, @/baseboard/sendingTexts): the text shows and the box empties the moment
  // Send is pressed; the send carries on in the background and its answer settles "Sending…". Nothing about the send
  // itself changed: the same two calls with the same details.
  const sendsInFlight = useRef(new Map<object, { id: string; ts: number; sentIn: string; target: string; claudeDraftSource: ClaudeDraftSource | null }>());
  const composerIdentity = useRef(smsComposerIdentityKey);
  composerIdentity.current = smsComposerIdentityKey;
  const draftNow = useRef(draft);
  draftNow.current = draft;
  const finishSend = (variables: { message: string }, outcome: "sent" | "failed", duplicate = false) => {
    const sent = sendsInFlight.current.get(variables);
    if (!sent) return;
    sendsInFlight.current.delete(variables);
    setSends((current) => withSendResult(current, sent.id, outcome));
    // The same words were already sent seconds ago: that first one is on its way, so this copy goes.
    if (duplicate) setConfirmedOutgoing((current) => current.filter((item) => !(item.content === variables.message && item.ts === sent.ts)));
    if (outcome === "failed") {
      // The words go back in an empty box in the same conversation, still marked as a Claude draft if they were one.
      if (composerIdentity.current === sent.sentIn && restoreDraft(draftNow.current, variables.message) === variables.message) {
        if (sent.claudeDraftSource) smsDraftAttribution.select(sent.claudeDraftSource, sent.target);
        setDraft(variables.message);
      }
      onNotice(NOT_SENT_NOTICE);
    }
  };
  const sendReply = trpc.leads.sendMessage.useMutation({
    onSuccess: (result, variables) => {
      finishSend(variables, sendOutcome(result), Boolean(result.duplicate));
      void utils.commandCenter.listCommandChatInbox.invalidate();
      void utils.leads.getCsConversation.invalidate({ sessionId: conversation.id });
    },
    onError: (_error, variables) => finishSend(variables, "failed"),
  });
  const sendWorkspaceMessage = trpc.leads.sendWorkspaceMessage.useMutation({
    onSuccess: (result, variables) => {
      finishSend(variables, sendOutcome(result));
      void utils.commandCenter.listCommandChatInbox.invalidate();
      void utils.leads.getCsConversation.invalidate({ sessionId: conversation.id });
      if (leadCardPhone && result.sessionId > 0) onSessionResolved(result.sessionId);
    },
    onError: (_error, variables) => finishSend(variables, "failed"),
  });
  const submit = () => {
    const message = draft.trim();
    if (!message) return;
    const claudeDraftSource = smsDraftAttribution.forSend(smsDraftTargetKey);
    const sent = newSentText(smsComposerIdentityKey, message, Date.now());
    const smsProvenance = reviewedClaudeSmsProvenance(claudeDraftSource, callerName);
    // On the screen at once, the box empty and ready for the next text.
    smsDraftAttribution.clear();
    setDraft("");
    scrollAfterSendRef.current = true;
    setSends((current) => [...current, sent]);
    setConfirmedOutgoing((current) => [...current, { role: "assistant", content: message, senderName: callerName, ts: sent.ts, ...(smsProvenance ? { smsProvenance } : {}) }]);
    if (leadCardPhone) {
      const variables = { phone: leadCardPhone, message, name: conversation.leadName ?? undefined, ...(claudeDraftSource ? { claudeDraftSource } : {}) };
      sendsInFlight.current.set(variables, { id: sent.id, ts: sent.ts, sentIn: smsComposerIdentityKey, target: smsDraftTargetKey, claudeDraftSource });
      sendWorkspaceMessage.mutate(variables);
      return;
    }
    const variables = { sessionId: conversation.id, message, fromNumberId: getCsInboxReplyPhoneNumberIdForSelectedConversation(conversation, conversations), source: "cs_inbox" as const, ...(claudeDraftSource ? { claudeDraftSource } : {}) };
    sendsInFlight.current.set(variables, { id: sent.id, ts: sent.ts, sentIn: smsComposerIdentityKey, target: smsDraftTargetKey, claudeDraftSource });
    sendReply.mutate(variables);
  };
  // Typing speed (owner-approved 2026-12-12): the drawn text history is kept while a reply is typed and is redrawn
  // only when the conversation itself changes (a text arrives or is sent, history loads, or a task appears).
  // Text reply box (owner-approved 2026-12-22): one name per run of texts from the same sender, one time under the last,
  // and a day line ("Today", "Yesterday") — shown on the light boards/Leads look only (sms-reply-box.css).
  // Instant texts (owner-approved 2026-12-22): while the history loads, the last text the list already has is shown (with
  // the reply box ready), instead of a spinner. Display only; the AI draft and tasks still read the real history.
  const previewMessage = useMemo<SmsInboxMessage | null>(() => {
    const text = conversation.lastMessageText?.trim();
    if (!text || displayMessages.length > 0 || !displayHistoryLoading) return null;
    return { role: conversation.lastSenderRole === "user" ? "user" : "assistant", content: text, ts: (conversation.lastMsgTs ?? conversation.lastMessageTs) || undefined };
  }, [conversation, displayMessages.length, displayHistoryLoading]);
  const smsGroups = useMemo(() => smsGroupFlags(displayMessages.map((message) => ({
    sender: message.role === "user" ? "in" : `out:${smsSenderLabel(message, UNNAMED_SMS_SENDER)}`,
    ts: message.ts,
  })), Date.now()), [displayMessages, callerName]);
  const [summaryOpen, setSummaryOpen] = useState(false);
  // Long texts (Thumbtack intros, pasted notices) fold to four lines on the light look; words unchanged.
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  useEffect(() => {
    const list = messageListRef.current;
    if (!list) return;
    const onScroll = () => setShowJumpToLatest(list.scrollHeight - list.scrollTop - list.clientHeight > 240);
    list.addEventListener("scroll", onScroll, { passive: true });
    return () => list.removeEventListener("scroll", onScroll);
  }, [conversation.id]);
  const jumpToLatest = () => messageListRef.current?.scrollTo({ top: messageListRef.current.scrollHeight, behavior: "smooth" });
  const copyCustomerPhone = (phone: string) => {
    void navigator.clipboard?.writeText(phone).then(() => onNotice("Number copied"), () => onNotice("Could not copy the number"));
  };
  const claudeDraftIdle = !currentClaudeDraft && !claudeDraftPending && !claudeDraftError && !claudeInitialPhoneMismatch;
  const messageList = useMemo(() => (
    <div className="ccc-live-sms-messages" ref={messageListRef}><ClaudeSmsConversationTasks sessionId={conversation.id} key={conversation.id}>{afterMessage => previewMessage
      ? <><div className="ccc-live-sms-day" role="status"><Loader2 className="animate-spin" />Loading earlier texts…</div><article className={`ccc-live-sms-message is-group-start is-group-end${previewMessage.role === "user" ? "" : " is-outgoing"}`}><small>{previewMessage.role === "user" ? conversation.personType === "team" ? name : "Customer" : "Last text sent"}{previewMessage.ts ? ` · ${formatTime(previewMessage.ts)}` : ""}</small><p>{renderMessageBody(previewMessage.content)}</p></article></>
      : displayMessages.length === 0 && (conversation.id > 0 || thumbtackHistorySessionId > 0) && displayHistoryLoading
      ? <div className="ccc-live-empty"><Loader2 className="animate-spin" />Loading text history…</div>
      : displayMessages.length === 0 && (conversation.id > 0 || thumbtackHistorySessionId > 0) && displayHistoryError
        ? <div className="ccc-live-empty" role="status">Text history could not be loaded.</div>
        : displayMessages.length === 0 ? <div className="ccc-live-empty" role="status">No text history yet.</div> : displayMessages.map((message, index) => {
      const outgoing = message.role !== "user";
      const senderName = message.senderName?.trim() || UNNAMED_SMS_SENDER;
      const senderLabel = smsSenderLabel(message, UNNAMED_SMS_SENDER);
      const parsedProvenance = smsSenderProvenanceSchema.safeParse(message.smsProvenance);
      const automaticSender = message.role === "assistant" && parsedProvenance.success
        && parsedProvenance.data.mode === "automatic" && message.opMsgId === parsedProvenance.data.providerMessageId;
      const senderPhotoUrl = automaticSender ? null : photoMap[senderName] ?? (senderName === callerName ? callerPhotoUrl : null);
      const attachments = smsMessageMedia(message);
      const group = smsGroups[index];
      const sendState = outgoing ? sendStateFor(sends, smsComposerIdentityKey, message) : null;
      return <Fragment key={`${message.ts ?? index}-${message.content}`}>{group?.day && <div className="ccc-live-sms-day" role="separator">{group.day}</div>}<article className={`ccc-live-sms-message ${outgoing ? "is-outgoing" : ""}${outgoing && (automaticSender || senderName === "Instinct") ? " is-ai" : ""}${group?.start === false ? "" : " is-group-start"}${group?.end === false ? "" : " is-group-end"}`} key={`${message.ts ?? index}-${message.content}`}><small>{outgoing ? <span className="ccc-live-sms-outbound-sender"><Avatar name={automaticSender ? "Claude AI" : senderName} photoUrl={senderPhotoUrl} className="ccc-live-sms-outbound-avatar" />{senderLabel}</span> : conversation.personType === "team" ? name : "Customer"}{message.ts ? ` · ${formatTime(message.ts)}` : ""}</small>{(message.content?.trim() || attachments.length === 0) && <p>{renderMessageBody(message.content)}</p>}<SmsEnglishLine text={message.content} />{attachments.length > 0 && <SmsMessageMedia urls={attachments} onOpenPhoto={setSmsPhotoViewer} />}{sendState && <small className={`ccc-live-sms-send-state is-${sendState}`} role="status">{SEND_STATE_LABEL[sendState]}</small>}{group && group.end && !group.start && message.ts ? <time className="ccc-live-sms-time">{formatTime(message.ts)}</time> : null}</article>{smsTaskAnchors[index] && afterMessage(smsTaskAnchors[index]!)}</Fragment>;
    })}</ClaudeSmsConversationTasks></div>
  ), [conversation.id, conversation.personType, previewMessage, displayMessages, displayHistoryLoading, displayHistoryError, thumbtackHistorySessionId,
    callerName, callerPhotoUrl, photoMap, name, smsTaskAnchors, smsGroups, sends, smsComposerIdentityKey]);
  return <div className="ccc-live-sms-backdrop" onMouseDown={onClose}><aside className="ccc-live-sms-drawer" onMouseDown={(event) => event.stopPropagation()}>
    <header><div>{isTeamConversation ? <span className="ccc-live-sms-drawer-team"><img src={customerPortraitFor(name)} alt={`Team portrait illustration for ${name}`} /></span> : <img src={customerPortraitFor(name)} alt={`Client portrait illustration for ${name}`} />}<span><strong>{name}{!isTeamConversation && <em className="ccc-live-sms-drawer-source">{lead?.sourceLabel || displayLeadSource(conversation.leadSource)}</em>}</strong><small>{isTeamConversation ? "Team text conversation" : conversation.leadPhone ? <button type="button" className="ccc-live-sms-copy" title="Copy number" onClick={() => copyCustomerPhone(conversation.leadPhone!)}>{conversation.leadPhone}</button> : "Text conversation"}</small>{todayVisit && todayLine && <small className={`ccc-live-sms-drawer-today ${teamRouteStatusClass(todayVisit.jobStatus)}`} aria-label={`Today's cleaning: ${todayLine}`} title={todayLine}><TeamRouteStatusIcon status={todayVisit.jobStatus} />{todayLine}</small>}</span></div><div className="ccc-live-sms-drawer-header-actions">{!isTeamConversation && <button type="button" className="ccc-live-sms-drawer-quote" aria-label={prepareQuoteAssistant.isPending ? "Reading lead details…" : "Create quote with AI"} title={prepareQuoteAssistant.isPending ? "Reading lead details…" : "Create quote with AI"} aria-busy={prepareQuoteAssistant.isPending} onClick={openQuoteAssistant} disabled={prepareQuoteAssistant.isPending}>{prepareQuoteAssistant.isPending ? <Loader2 className="animate-spin" /> : <CircleDollarSign />}<span className="ccc-live-sms-drawer-btn-label">Quote</span></button>}{!isTeamConversation && lead && <button type="button" className="ccc-live-sms-drawer-detail" aria-label={`View lead details for ${name}`} title="View lead details" onClick={() => onOpenLeadDetails(lead)}><Eye /><span className="ccc-live-sms-drawer-btn-label">Lead</span></button>}<button type="button" aria-label="Close text conversation" onClick={onClose}><X /></button></div></header>
    {/* What Instinct knows (owner, 2026-12-01): the AI's own booking information for this customer, read-only. */}
    {!isTeamConversation && conversation.id > 0 && <InstinctCustomerCard sessionId={conversation.id} />}
    {isTeamConversation && activeScheduleTeam && <section className="ccc-live-sms-team-schedule" aria-label={`${activeScheduleTeam.name} schedule for today`}><header><span><CalendarClock />Today&apos;s schedule</span><b>{teamRoute.length} {teamRoute.length === 1 ? "stop" : "stops"}</b></header>{teamRoute.length ? <ol>{teamRoute.slice(0, 4).map((job) => { const etaLabel = teamRouteEtaLabel(job.jobStatus, job.etaTimestamp); return <li key={job.id}><time>{scheduleTimeLabel(job.serviceDateTime)}</time><strong>{job.customerName || "Customer"}</strong><span className={`ccc-live-sms-job-status ${teamRouteStatusClass(job.jobStatus)}`}><TeamRouteStatusIcon status={job.jobStatus} /><b>{teamRouteStatusLabel(job.jobStatus)}</b>{etaLabel && <small>{etaLabel}</small>}</span></li>; })}</ol> : <p>No scheduled stops today.</p>}{teamRoute.length > 4 && <a href="/admin/schedule">View all {teamRoute.length} stops <ChevronRight /></a>}</section>}
    {conversation.aiSummary?.trim() && <div className={`ccc-live-sms-summary${summaryOpen ? " is-open" : ""}`} role="button" tabIndex={0} aria-expanded={summaryOpen} onClick={() => setSummaryOpen((value) => !value)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSummaryOpen((value) => !value); } }}><Sparkles /><span><b>AI summary</b><small>{conversation.aiSummary}</small></span></div>}
    {messageList}
    {smsPhotoViewer && <SmsPhotoViewer viewer={smsPhotoViewer} onChange={(index) => setSmsPhotoViewer(current => current && { ...current, index })} onClose={() => setSmsPhotoViewer(null)} />}
    <footer>
      {showJumpToLatest && <button type="button" className="ccc-live-sms-jump" onClick={jumpToLatest}><ChevronDown />Latest message</button>}
      {claudeDraftVisible && <article className={`ccc-live-sms-ai-draft-card${claudeDraftIdle ? " is-idle" : ""}`} aria-label="Optional Claude draft"><header><span><Sparkles />Claude alternative</span><small>Optional · review only</small></header>
        {currentClaudeDraft && <><small>{currentClaudeDraft.kind === "initial_lead" ? `First lead reply · ${currentClaudeDraft.customerPhone}` : `Reply on ${currentClaudeDraft.receivingPhoneNumber}`}</small><p>{currentClaudeDraft.replyText}</p></>}
        {claudeInitialPhoneMismatch && <p role="status">The linked conversation has a different phone. Claude will draft from this lead card only; replies still go to the card's phone.</p>}
        {claudeDraftError && <p role="status">{claudeDraftError}</p>}
        <div><button type="button" className="ccc-live-sms-ai-draft-insert" disabled={!claudeDraftEligible || claudeDraftPending} onClick={() => void generateClaudeDraft()}>{claudeDraftPending ? <Loader2 className="animate-spin" /> : <Sparkles />}{claudeDraftPending ? "Getting Claude draft…" : "Get Claude draft"}</button>
          {currentClaudeDraft && <><button type="button" className="ccc-live-sms-ai-draft-insert" disabled={!allowClaudeUse} onClick={useClaudeReply}><Pencil />Use reply</button><button type="button" className="ccc-live-sms-ai-draft-regenerate" onClick={() => setClaudeDraft(null)}>Discard</button></>}
        </div></article>}
      {instinctPausePhone && <InstinctPauseBar phone={instinctPausePhone} hasDraft={draft.trim().length > 0} />}
      <div className="ccc-live-sms-composer"><textarea ref={smsComposerRef} value={draft} onBeforeInput={(event) => smsDraftAttribution.beforeReplace(event.currentTarget.value, event.currentTarget.selectionStart, event.currentTarget.selectionEnd)} onPaste={(event) => smsDraftAttribution.beforeReplace(event.currentTarget.value, event.currentTarget.selectionStart, event.currentTarget.selectionEnd)} onCut={(event) => smsDraftAttribution.beforeReplace(event.currentTarget.value, event.currentTarget.selectionStart, event.currentTarget.selectionEnd)} onChange={(event) => { smsDraftAttribution.edit(event.target.value); setDraft(event.target.value); }} onInput={(event) => resizeSmsComposer(event.currentTarget)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submit(); } else if (event.key === "Backspace" || event.key === "Delete" || (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey)) { smsDraftAttribution.beforeReplace(event.currentTarget.value, event.currentTarget.selectionStart, event.currentTarget.selectionEnd); } }} placeholder="Write a text reply…" /><button type="button" disabled={!draft.trim()} aria-label="Send text reply" onClick={submit}><Send /></button></div>
      {/* Text reply box (owner-approved 2026-12-22): Claude draft shortcut and the characters/texts count under the typing box (light look only). */}
      <div className="ccc-live-sms-tools">{claudeDraftVisible && claudeDraftIdle && <button type="button" className="ccc-live-sms-claude-quick" title="Optional · review only" disabled={!claudeDraftEligible || claudeDraftPending} onClick={() => void generateClaudeDraft()}><Sparkles />Claude draft</button>}{draft && <span className="ccc-live-sms-count">{smsCountLabel(draft)}</span>}</div>
    </footer>
    {quoteAssistantOpen && quoteAssistantFields && <QuoteAssistantModal
      customerName={name}
      customerPhone={leadCardPhone || conversation.leadPhone || ""}
      fields={quoteAssistantFields}
      initialMissing={quoteAssistantMissing}
      priceDollars={quoteAssistantPrice}
      error={quoteAssistantError}
      pending={createQuoteAssistant.isPending}
      onFieldsChange={setQuoteAssistantFields}
      onClose={() => { setQuoteAssistantOpen(false); setQuoteAssistantError(""); }}
      onCreate={() => createQuoteAssistant.mutate({
        customerName: name,
        customerPhone: leadCardPhone || conversation.leadPhone || "",
        requestedLocalDate: nextQuoteDate(),
        requestedLocalTime: quoteRequestedTime(lead),
        address: lead?.address || undefined,
        pricing: {
          pricingMode: "home",
          serviceId: quoteServiceId(quoteAssistantFields.serviceType),
          bedrooms: Number.parseInt(quoteAssistantFields.bedrooms || "0", 10),
          bathrooms: Number.parseInt(quoteAssistantFields.bathrooms || "1", 10),
          homeType: quoteHomeType(lead?.propertyType || null),
          condition: quoteAssistantFields.condition ?? 5,
          maidCount: 1,
          hourCount: 1,
          extras: quoteAssistantFields.extras || [],
          recurrence: "one-time",
          ...(quoteAssistantFields.customPriceDollars?.trim() ? { customPriceCents: Math.round(Number(quoteAssistantFields.customPriceDollars) * 100) } : {}),
        },
        notes: [lead?.summary, lead?.description, lead?.detail].filter((value): value is string => Boolean(value?.trim())),
      })}
    />}
  </aside></div>;
}

function QuoteAssistantModal({ customerName, customerPhone, fields, initialMissing, priceDollars, error, pending, onFieldsChange, onClose, onCreate }: {
  customerName: string;
  customerPhone: string;
  fields: QuoteAssistantFields;
  initialMissing: string[];
  priceDollars: number | null;
  error: string;
  pending: boolean;
  onFieldsChange: (fields: QuoteAssistantFields) => void;
  onClose: () => void;
  onCreate: () => void;
}) {
  const currentMissing = [
    !fields.bedrooms && "bedrooms",
    !fields.bathrooms && "bathrooms",
    !fields.serviceType && "serviceType",
    !fields.condition && "condition",
    !(fields.extrasConfirmed || fields.extras !== null) && "extras",
  ].filter((value): value is string => Boolean(value));
  const customPriceDollars = fields.customPriceDollars?.trim() ?? "";
  const customPriceCents = customPriceDollars === "" ? undefined : Math.round(Number(customPriceDollars) * 100);
  const customPriceInvalid = customPriceDollars !== "" && (customPriceCents === undefined || !Number.isFinite(customPriceCents) || customPriceCents < 1 || customPriceCents > 1_000_000);
  const toggleExtra = (id: string, checked: boolean) => {
    const extras = fields.extras ?? [];
    onFieldsChange({
      ...fields,
      extras: checked ? [...extras.filter((extra) => extra.id !== id), { id, quantity: 1 }] : extras.filter((extra) => extra.id !== id),
      extrasConfirmed: true,
    });
  };
  return <div className="ccc-modal-backdrop ccc-live-quote-assistant-backdrop" onMouseDown={onClose}>
    <section className="ccc-static-modal ccc-live-quote-assistant-modal" onMouseDown={(event) => event.stopPropagation()}>
      <header><div><Sparkles /><span><strong>Create quote with AI</strong><small>Review the extracted details before creating the link</small></span></div><button type="button" onClick={onClose} aria-label="Close quote assistant"><X /></button></header>
      <div className="ccc-live-quote-assistant-customer"><strong>{customerName}</strong><span>{formatPhoneDisplay(customerPhone)}</span></div>
      <div className="ccc-live-quote-assistant-grid">
        <label>Bedrooms<input value={fields.bedrooms ?? ""} onChange={(event) => onFieldsChange({ ...fields, bedrooms: event.target.value || null })} placeholder="e.g. 2 Bedrooms" /></label>
        <label>Bathrooms<input value={fields.bathrooms ?? ""} onChange={(event) => onFieldsChange({ ...fields, bathrooms: event.target.value || null })} placeholder="e.g. 1 Bathroom" /></label>
        <label>Cleaning type<select value={fields.serviceType ?? ""} onChange={(event) => onFieldsChange({ ...fields, serviceType: event.target.value || null })}><option value="">Select type</option><option>Standard Cleaning</option><option>Deep Cleaning</option><option>Move-In / Move-Out Cleaning</option></select></label>
        <label>Home condition (1–10)<input type="number" min="1" max="10" value={fields.condition ?? ""} onChange={(event) => onFieldsChange({ ...fields, condition: event.target.value ? Number(event.target.value) : null })} placeholder="5" /></label>
        <label>Custom first-cleaning amount (optional)<input type="number" min="1" max="10000" step="0.01" value={fields.customPriceDollars ?? ""} onChange={(event) => onFieldsChange({ ...fields, customPriceDollars: event.target.value })} placeholder={priceDollars !== null ? priceDollars.toFixed(2) : "0.00"} /></label>
      </div>
      <fieldset className="ccc-live-quote-assistant-extras"><legend>Included add-ons</legend>{QUOTE_EXTRA_OPTIONS.map(([id, label]) => <label key={id}><input type="checkbox" checked={Boolean(fields.extras?.some((extra) => extra.id === id))} onChange={(event) => toggleExtra(id, event.target.checked)} />{label}</label>)}<label><input type="checkbox" checked={fields.extrasConfirmed === true && fields.extras?.length === 0} onChange={(event) => { if (event.target.checked) onFieldsChange({ ...fields, extras: [], extrasConfirmed: true }); }} />No add-ons</label></fieldset>
      {priceDollars !== null && currentMissing.length === 0 && !customPriceInvalid && <div className="ccc-live-quote-assistant-price">{customPriceCents !== undefined ? "Custom first-cleaning price" : "Verified first-cleaning price"}<strong>${((customPriceCents ?? priceDollars * 100) / 100).toFixed(0)}</strong></div>}
      {currentMissing.length > 0 && <p className="ccc-live-quote-assistant-missing">Review required: {currentMissing.join(", ")}. {initialMissing.length > 0 && "AI left these blank because they were not explicit in the conversation."}</p>}
      {customPriceInvalid && <p className="ccc-live-quote-assistant-error" role="alert">Enter a valid amount between $1 and $10,000.</p>}
      {error && <p className="ccc-live-quote-assistant-error" role="alert">{error}</p>}
      <footer><button type="button" onClick={onClose}>Cancel</button><button type="button" className="ccc-live-quote-assistant-create" disabled={pending || !customerPhone.trim() || currentMissing.length > 0 || customPriceInvalid} onClick={onCreate}>{pending ? <Loader2 className="animate-spin" /> : <Sparkles />}{pending ? "Creating…" : "Create quote & add SMS"}</button></footer>
    </section>
  </div>;
}

/** Before/after photos an AI teammate attached to their reply (owner-approved 2026-12-23), in the board feed and in threads. */
function AgentCleaningPhotos({ metadata }: { metadata: string | null }) {
  const set = useMemo(() => cleaningPhotosFromMetadata(metadata), [metadata]);
  return set ? <CleaningPhotosCard set={set} /> : null;
}

/** A teammate's plan or morning update as a list, or their "all done" with every box ticked; null for any other message.
 *  Shared by the feed and threads (owner, 2026-12-26: "make sure all cards and tables work in threads as well"). */
function agentPlanBody(body: string, metadata: string | null, mentionPattern: RegExp | null): ReactNode | null {
  // A teammate's plan for a multi-step request (owner-approved 2026-12-19): their words, then the list, ticked off as they go.
  // A plan, or a morning update (owner-approved 2026-12-19), shows as the same plain list.
  const agentPlan = agentPlanFromMetadata(metadata) ?? agentMorningFromMetadata(metadata);
  if (agentPlan) return <TeamChatText mentionPattern={mentionPattern}>{agentPlan.intro && <p>{renderMessageBody(agentPlan.intro, mentionPattern)}</p>}<AgentPlanSteps plan={agentPlan} />{agentPlan.details && <p className="bb-agent-plan-details">{renderMessageBody(agentPlan.details, mentionPattern)}</p>}</TeamChatText>;
  // A teammate's "all done" message (owner, 2026-12-19): their words, then the plan's same list with every box ticked.
  const planDone = agentPlanDoneFromMetadata(metadata);
  if (planDone) return <TeamChatText mentionPattern={mentionPattern}><p>{renderMessageBody(body, mentionPattern)}</p><AgentPlanSteps plan={planDone} /></TeamChatText>;
  return null;
}

/** An AI teammate's post with "| a | b |" tables in it (owner-approved 2026-12-28): the tables drawn as tables; null when it has none. */
function agentTablesBody(body: string, mentionPattern: RegExp | null): ReactNode | null {
  const segments = body.includes("|") ? splitPostTables(body) : null;
  return segments ? <TeamChatText mentionPattern={mentionPattern}><PostWithTables segments={segments} renderText={(text) => renderMessageBody(text, mentionPattern)} /></TeamChatText> : null;
}

/** An AI teammate's thread reply (owner-approved 2026-12-27, threads only): in parts (headline, facts, "Needs you" with buttons) when they wrote it
 * so, else in paragraphs. Null: shown as before. */
function agentPostView(entry: { id?: number | null; threadParentId?: number | null; from: string; role?: string | null; body: string; metadata?: string | null },
  mentionPattern: RegExp | null, onQuickReply?: CommandChatExtras["onQuickReply"]): ReactNode | null {
  if (entry.role !== "agent") return null;
  const render = (text: string) => renderMessageBody(text, mentionPattern);
  const parts = postPartsFrom(entry.metadata ?? null);
  if (parts) {
    const threadId = answerThreadId(entry);
    return <TeamChatText mentionPattern={mentionPattern}><AgentPostBody parts={parts} agent={entry.from} renderText={render}
      onAnswer={onQuickReply && threadId ? (text) => onQuickReply(threadId, text) : null} /></TeamChatText>;
  }
  const tables = agentTablesBody(entry.body, mentionPattern);
  if (tables) return tables;
  const paras = paragraphs(entry.body);
  if (paras.length < 2) return null;
  return <TeamChatText mentionPattern={mentionPattern}><div className="bb-post">{paras.map((text, index) => <p key={index} className="bb-post-para">{render(text)}</p>)}</div></TeamChatText>;
}

/** Every card and table under a message, the same in the feed and in threads (owner, 2026-12-26: "make sure all cards and
 *  tables work in threads as well"). Add a new card here, never only in one of them. */
function MessageCards({ id, from, role, metadata, ts, inThread = false }: { id: number | undefined; from: string; role: string | null | undefined; metadata: string | null; ts: number; inThread?: boolean }) {
  const agent = role === "agent";
  // A teammate's call result (owner-approved 2026-12-19): the recording and transcript under their message.
  const agentCall = agentCallFromMetadata(metadata);
  // A teammate's timers (owner-approved 2026-12-20): when they will check and what, with Cancel, then how it went.
  const agentTimers = agentTimersFromMetadata(metadata);
  // A group text a teammate drafted (owner-approved 2026-12-23): who gets it, Send, then who answered.
  const groupTextId = groupTextIdFromMetadata(metadata);
  const invoiceCards = agent ? invoiceCardsFromMetadata(metadata) : { setupId: null, personSearch: null };
  const todaysJobs = agent ? todaysJobsFromMetadata(metadata) : null;
  // A report card (owner-approved 2026-12-28): the numbers an AI teammate looked up, under their reply.
  const report = agent ? reportFromMetadata(metadata) : null;
  return <>{agent && id !== undefined && <CardSendBox messageId={Number(id)} metadata={metadata} />}{agentCall && <AgentCallResult call={agentCall} />}{agentTimers.length > 0 && id !== undefined && <AgentTimers messageId={Number(id)} teammate={from} timers={agentTimers} />}{groupTextId && <GroupTextCard id={groupTextId} />}{invoiceCards.setupId && <InvoiceSetupCard id={invoiceCards.setupId} />}{invoiceCards.personSearch !== null && <InvoicePersonPanel search={invoiceCards.personSearch} />}{agent && <AgentCleaningPhotos metadata={metadata} />}{agent && leadPipelineFromMetadata(metadata) && <LeadPipelineCard agent={from} />}{agent && followUpsFromMetadata(metadata) && <FollowUpsCard />}{agent && todaysJobs && <TodaysJobsCard meta={todaysJobs} agent={from} />}{agent && moneyDeskCardFromMetadata(metadata) && <MoneyDeskCard metadata={metadata} />}{report && <ReportCard report={report} messageId={id} postedAtMs={ts} />}{/* Threads only (owner-approved 2026-12-27): the done list as its own message with a Done box; the board keeps its lines. */}
    {agent && (inThread ? <AgentDoneMessage metadata={metadata} author={from} repliedAt={ts} /> : <AgentActionLines metadata={metadata} author={from} repliedAt={ts} />)}{agent && <HandoffOpenCard metadata={metadata} />}</>;
}

type ThreadEntryLike = { from: string; body: string; ts: number; id?: number; role?: string; quickAction?: string | null; metadata?: string | null; mediaUrl?: string | null; threadParentId?: number | null };

function threadEntryMessage(entry: ThreadEntryLike & { id: number }): ChannelMessage {
  return { id: entry.id, ts: entry.ts, from: entry.from, role: (entry.role === "agent" || entry.role === "system" ? entry.role : "office"), body: entry.body, mediaUrl: entry.mediaUrl ?? null,
    quickAction: entry.quickAction ?? null, metadata: entry.metadata ?? null, replyToId: null, replyToBody: null, replyToAuthor: null, threadParentId: null, threadParentBody: null,
    threadParentFrom: null, replyCount: 0 };
}

/** The card a thread starts from, drawn at the top of the thread as in the feed (owner, 2026-12-26); null when it is a plain message. */
function ThreadRootCard({ entry }: { entry: ThreadEntryLike }) {
  const boardLook = Boolean(useTaskPopupLook()["data-cct-look"]);
  const hasTasks = useHasCustomerTasks();
  if (entry.id === undefined) return null;
  const message = threadEntryMessage({ ...entry, id: entry.id });
  if (message.quickAction === CLAUDE_CUSTOMER_TASK_ACTION) return hasTasks ? <ClaudeCustomerTaskStreamCard taskId={customerTaskIdFromMessage(message)} /> : null;
  if (message.quickAction === "payment_recovery") return boardLook ? <BoardPaymentCard message={message} /> : <LivePaymentRecoveryCard message={message} />;
  if (message.quickAction === "launch27_change") return boardLook ? <BoardLaunch27Card message={message} /> : <LiveLaunch27ChangeCard message={message} />;
  if (message.quickAction === "lockout_case") return <LockoutCaseCard messageId={message.id} />;
  if (message.quickAction === "emergency_case") return <EmergencyCaseCard messageId={message.id} />;
  // My Home changes (owner, 2026-12-30: "also need the same cards in threads"): the same change card as on the board.
  if (boardLook && (message.quickAction === MY_HOME_CHANGE || message.quickAction === MY_HOME_REQUEST) && changeCardStatus(message.quickAction, message.body, message.metadata)) {
    const maya = { name: BOARD_PERSONAS.maya.name, photo: BOARD_PERSONAS.maya.photo };
    return message.quickAction === MY_HOME_CHANGE
      ? <MyHomeChangeCard message={message} at={message.ts} agent={maya} />
      : <PortalRequestCard message={message} at={message.ts} agent={maya} />;
  }
  // New bookings (owner, 2026-12-31): the same new-booking card as on the board.
  if (boardLook && message.quickAction === NEW_BOOKING) return <NewBookingCard message={message} at={message.ts} agent={{ name: BOARD_PERSONAS.maya.name, photo: BOARD_PERSONAS.maya.photo }} />;
  const confirmationReply = confirmationReplyFromMessage(message);
  if (confirmationReply) return boardLook ? <BoardConfirmationReply alert={confirmationReply} timestamp={message.ts} messageId={message.id} metadata={message.metadata} /> : <ConfirmationReplyCard alert={confirmationReply} timestamp={message.ts} />;
  const callHandoff = callHandoffFromMessage(message);
  if (callHandoff) return <IncomingCallHandoffCard handoff={callHandoff} evidence={null} timestamp={message.ts} claimMessage={boardLook ? { id: message.id, metadata: message.metadata } : undefined} />;
  const alert = message.role === "system" ? systemAlertView(message.body) : null;
  if (alert) return boardLook ? <BoardAlertCard messageId={message.id} metadata={message.metadata} alert={alert} body={message.body} quickAction={message.quickAction ?? null} /> : <SystemAlertCard alert={alert} timestamp={message.ts} />;
  return null;
}

/**
 * A customer-task card's thread (owner, 2026-12-28: "first post should probably be Maya introducing the card and then
 * continuing on"): the card as in the board feed, which Maya delivers herself. If the task isn't in the list (or the list
 * isn't here), Maya with the thread's title instead, never an empty post.
 */
function TaskThreadRoot({ entry }: { entry: ThreadEntryLike & { id: number } }) {
  const tasks = useOptionalCustomerTasks();
  const boardLook = Boolean(useTaskPopupLook()["data-cct-look"]);
  const taskId = customerTaskIdFromMessage(threadEntryMessage(entry));
  const task = tasks && taskId !== null ? tasks.tasks.find((record) => record.id === taskId) ?? null : null;
  const card = tasks && (task || tasks.loading) ? <ClaudeCustomerTaskStreamCard taskId={taskId} /> : null;
  const title = firstLine(entry.body).trim() || "A customer task";
  // The board look's card shows Maya delivering it; the dark look has no such frame, so Maya is drawn above it.
  if (card && boardLook) return card;
  return <BoardDelivered name={BOARD_PERSONAS.maya.name} photo={BOARD_PERSONAS.maya.photo} time={feedTime(entry.ts)} line={card ? null : title}>{card}</BoardDelivered>;
}

function threadRootHasCard(entry: ThreadEntryLike): boolean {
  if (entry.id === undefined) return false;
  const message = threadEntryMessage({ ...entry, id: entry.id });
  return ["payment_recovery", "launch27_change", "lockout_case", "emergency_case", NEW_BOOKING, CLAUDE_CUSTOMER_TASK_ACTION].includes(message.quickAction ?? "")
    || ((message.quickAction === MY_HOME_CHANGE || message.quickAction === MY_HOME_REQUEST) && Boolean(changeCardStatus(message.quickAction, message.body, message.metadata)))
    || Boolean(confirmationReplyFromMessage(message) || callHandoffFromMessage(message) || (message.role === "system" && systemAlertView(message.body)));
}

function LiveThreadEntry({ entry, mine, photo, root = false }: { entry: ThreadEntryLike; mine: boolean; photo: string | null; root?: boolean }) {
  const [editing, setEditing] = useState(false);
  // A thread that starts from a card shows the card at its top (owner, 2026-12-26).
  const rootCard = root && threadRootHasCard(entry);
  // Command Chat part 2 (owner-approved 2026-12-12): photos, files, reactions, formatting and "Seen by" in threads.
  const extras = useCommandChatExtras();
  const media = mediaUrls(entry.mediaUrl ?? null);
  const photos = media.filter((url) => !isChatFileUrl(url));
  const files = media.filter(isChatFileUrl);
  // Command Chat (owner-approved 2026-12-12): "(edited)", deleted replies, and Edit/Delete on your own replies.
  const deleted = chatMessageFlags(entry.metadata).deleted;
  const changeable = entry.id !== undefined ? { id: entry.id, from: entry.from, role: entry.role ?? null, quickAction: entry.quickAction ?? null, metadata: entry.metadata ?? null } : null;
  // A customer-task card's thread starts with Maya and the card (owner, 2026-12-28), not an "Instinct" post.
  if (root && entry.id !== undefined && entry.quickAction === CLAUDE_CUSTOMER_TASK_ACTION && !deleted) {
    const taskEntry = { ...entry, id: entry.id };
    return <article id={`ccc-thread-entry-${entry.id}`} className="ccc-live-thread-entry is-root is-task-root"><div><section className="bb-thread-root-card"><TaskThreadRoot entry={taskEntry} /></section>{entry.id > 0 && <div className="ccc-live-thread-tools"><ReactionRow reactions={extras.reactionsByMessage[entry.id] ?? {}} onReaction={(emoji) => extras.onReaction(entry.id!, emoji)} /></div>}</div></article>;
  }
  return <article id={entry.id !== undefined ? `ccc-thread-entry-${entry.id}` : undefined} className={`ccc-live-thread-entry ${mine ? "is-mine" : ""} ${root ? "is-root" : ""}`}><Avatar name={entry.from} photoUrl={photo} className="ccc-group-avatar" /><div><div><strong>{entry.from}</strong>{entry.role === "agent" && <HandoffChip metadata={entry.metadata} />}<time>{formatTime(entry.ts)}</time><ChatEditedMark metadata={entry.metadata} /></div>{deleted ? <ChatDeletedBody from={entry.from} metadata={entry.metadata} /> : editing && changeable ? <ChatMessageEditor messageId={changeable.id} initialBody={entry.body} onDone={() => setEditing(false)} /> : rootCard ? <div className="bb-thread-root-card"><ThreadRootCard entry={entry} /></div> : agentPlanBody(entry.body, entry.metadata ?? null, extras.mentionPattern) ?? agentPostView(entry, extras.mentionPattern, extras.onQuickReply) ?? <TeamChatText mentionPattern={extras.mentionPattern}><p>{renderMessageBody(entry.body)}</p></TeamChatText>}{!deleted && <section className="ccc-thread-cards"><MessageCards id={entry.id} from={entry.from} role={entry.role} metadata={entry.metadata ?? null} ts={entry.ts} inThread /></section>}{!deleted && photos.length > 0 && <div className="ccc-live-message-media">{photos.map((url) => <button type="button" key={url} onClick={() => extras.onOpenPhoto(url, photos)} aria-label="Open command attachment"><img src={commandAttachmentUrl(url)} alt="Command attachment" /></button>)}</div>}{!deleted && files.length > 0 && <ChatFileList urls={files} />}{entry.id !== undefined && entry.id > 0 && !editing && !deleted && <div className="ccc-live-thread-tools"><ReactionRow reactions={extras.reactionsByMessage[entry.id] ?? {}} onReaction={(emoji) => extras.onReaction(entry.id!, emoji)} />{changeable && <ChatMessageChangeTools message={changeable} scope="channel" onEdit={() => setEditing(true)} />}</div>}{extras.threadSeenBy && extras.threadSeenBy.messageId === entry.id && <SeenByLine names={extras.threadSeenBy.names} />}</div></article>;
}

function LeadBookingAmountModal({ lead, amount, error, pending, onAmount, onClose, onSubmit }: { lead: CommandLead; amount: string; error: string; pending: boolean; onAmount: (value: string) => void; onClose: () => void; onSubmit: () => void }) {
  return <div className="ccc-modal-backdrop" onMouseDown={onClose}><section className="ccc-static-modal ccc-live-action-modal" onMouseDown={(event) => event.stopPropagation()}><header><div><CircleDollarSign /><span><strong>Confirm booking</strong><small>{lead.name}</small></span></div><button type="button" onClick={onClose} aria-label="Close booking amount prompt"><X /></button></header><label>Booked amount<input type="number" min="1" step="1" value={amount} onChange={(event) => onAmount(event.target.value)} placeholder="e.g. 320" autoFocus /></label>{error && <p className="ccc-booking-amount-error">{error}</p>}<footer><button type="button" onClick={onClose}>Cancel</button><button type="button" disabled={!amount.trim() || pending} onClick={onSubmit}>{pending ? <Loader2 className="animate-spin" /> : <Check />}{pending ? "Saving…" : "Mark booked"}</button></footer></section></div>;
}

function ActionModal({ kind, onClose, issueTitle, issueNotes, issueType, reminderBody, reminderMinutes, pinBody, bookingPerson, bookingAmount, onIssueTitle, onIssueNotes, onIssueType, onReminderBody, onReminderMinutes, onPinBody, onBookingPerson, onBookingAmount, pending, onSubmit }: { kind: Exclude<ModalKind, null>; onClose: () => void; issueTitle: string; issueNotes: string; issueType: (typeof ISSUE_TYPES)[number][0]; reminderBody: string; reminderMinutes: number; pinBody: string; bookingPerson: string; bookingAmount: string; onIssueTitle: (value: string) => void; onIssueNotes: (value: string) => void; onIssueType: (value: (typeof ISSUE_TYPES)[number][0]) => void; onReminderBody: (value: string) => void; onReminderMinutes: (value: number) => void; onPinBody: (value: string) => void; onBookingPerson: (value: string) => void; onBookingAmount: (value: string) => void; pending: boolean; onSubmit: () => void }) {
  const config = { issue: ["Open issue", "Post issue"], reminder: ["Set reminder", "Schedule reminder"], pin: ["Pin a note", "Pin note"], booking: ["Announce booking", "Announce"] } as const;
  const [title, action] = config[kind];
  const validBookingAmount = /^\d+$/.test(bookingAmount.trim()) && Number(bookingAmount.trim()) > 0 && Number.isSafeInteger(Number(bookingAmount.trim())) && Number(bookingAmount.trim()) <= MAX_MANUAL_BOOKING_DOLLARS;
  const valid = kind === "issue" ? issueTitle.trim() : kind === "reminder" ? reminderBody.trim() : kind === "pin" ? pinBody.trim() : Boolean(bookingPerson.trim()) && validBookingAmount;
  return <div className="ccc-modal-backdrop" onMouseDown={onClose}><section className="ccc-static-modal ccc-live-action-modal" onMouseDown={(event) => event.stopPropagation()}><header><div>{kind === "issue" ? <AlertTriangle /> : kind === "reminder" ? <CalendarClock /> : kind === "pin" ? <Pin /> : <Sparkles />}<span><strong>{title}</strong><small>Command channel action</small></span></div><button type="button" onClick={onClose}><X /></button></header>{kind === "issue" && <><label>Issue title<input value={issueTitle} onChange={(event) => onIssueTitle(event.target.value)} placeholder="What needs attention?" autoFocus /></label><label>Type<select value={issueType} onChange={(event) => onIssueType(event.target.value as (typeof ISSUE_TYPES)[number][0])}>{ISSUE_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label>Notes<textarea value={issueNotes} onChange={(event) => onIssueNotes(event.target.value)} placeholder="Add relevant context…" /></label></>}{kind === "reminder" && <><label>Reminder<textarea value={reminderBody} onChange={(event) => onReminderBody(event.target.value)} placeholder="What should the team remember?" autoFocus /></label><div className="ccc-live-minute-pills">{[5, 15, 30, 60].map((minutes) => <button type="button" className={reminderMinutes === minutes ? "active" : ""} key={minutes} onClick={() => onReminderMinutes(minutes)}>{minutes < 60 ? `${minutes} min` : "1 hour"}</button>)}</div></>}{kind === "pin" && <label>Note<textarea value={pinBody} onChange={(event) => onPinBody(event.target.value)} placeholder="Keep this at the top of the channel…" autoFocus /></label>}{kind === "booking" && <><label>Customer name<input value={bookingPerson} onChange={(event) => onBookingPerson(event.target.value)} placeholder="Customer name" autoFocus /></label><label>Amount<input type="number" min="1" max={MAX_MANUAL_BOOKING_DOLLARS} step="1" inputMode="numeric" value={bookingAmount} onChange={(event) => onBookingAmount(event.target.value)} placeholder="e.g. 320" /></label></>}<footer><button type="button" onClick={onClose}>Cancel</button><button type="button" disabled={!valid || pending} onClick={onSubmit}>{pending ? <Loader2 className="animate-spin" /> : <Send />}{action}</button></footer></section></div>;
}

function fileToBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function blobToBase64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
