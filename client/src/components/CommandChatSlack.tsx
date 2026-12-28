/**
 * Command Chat, Slack-style basics (owner-approved 2026-12-12), part 1:
 *   - desktop pop-up alerts while Command Chat is open (no phone/web push) + unread count in the browser tab;
 *   - edit / delete your own typed messages ("(edited)", "This message was deleted.");
 *   - search the command channel, its threads and your own private messages;
 *   - private messages between office staff (the server decides who may read what).
 * The server (server/commandChatSlack.ts) enforces every rule; this file only shows what the server allows.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import { Loader2, Lock, MessageSquare, Paperclip, Pencil, Reply, Search, Send, Trash2, X } from "lucide-react";
import { trpc } from "@/lib/trpc";
import type { AppRouter } from "../../../server/routers";
import { BOARD_TEAM_ROSTER } from "@shared/boardTeams";
import { StaffCallButton } from "./StaffCalls";
import { CHAT_ATTACH_ACCEPT, CHAT_GROUP_WINDOW_MS, ChatFileList, FormattedChatBody, PendingAttachment, ReactionPicker, TypingLine, firstUnreadMessageId, isChatFileUrl, useChatAttachmentUpload, useTypers, useTypingSender } from "./CommandChatSlackExtras";
import "./dm-panel.css";

type Outputs = inferRouterOutputs<AppRouter>["opsChat"];
export type ChatIdentityView = Outputs["chatIdentity"];
export type TeamChatSearchResult = Outputs["searchTeamChat"][number];
/** A department board's room key (server/boardRooms.ts BOARD_ROOM_KEYS). */
type BoardRoomKey = NonNullable<inferRouterInputs<AppRouter>["opsChat"]["searchTeamChat"]["board"]>;
export type DirectInboxPerson = Outputs["directMessageInbox"][number];
type DirectConversation = Outputs["directMessageConversation"];
type DirectMessageRow = DirectConversation["messages"][number];

export const DELETED_MESSAGE_TEXT = "This message was deleted.";
export const DESKTOP_ALERTS_STORAGE_KEY = "cmd_desktop_alerts";
/** The attachment column holds 512 characters; three storage links always fit. */
export const MAX_DIRECT_MESSAGE_PHOTOS = 3;

// ── Message flags and who may change a message ─────────────────────────────────────────────────────────────

export function chatMessageFlags(metadata: string | null | undefined): { editedAt: number | null; deleted: boolean; deletedBy: string | null } {
  if (!metadata || (!metadata.includes("chatEdit") && !metadata.includes("chatDeleted"))) return { editedAt: null, deleted: false, deletedBy: null };
  try {
    const parsed = JSON.parse(metadata) as { chatEdit?: { at?: unknown }; chatDeleted?: { by?: unknown } } | null;
    return {
      editedAt: typeof parsed?.chatEdit?.at === "number" ? parsed.chatEdit.at : null,
      deleted: Boolean(parsed?.chatDeleted),
      deletedBy: typeof parsed?.chatDeleted?.by === "string" ? parsed.chatDeleted.by : null,
    };
  } catch {
    return { editedAt: null, deleted: false, deletedBy: null };
  }
}

export function isMyChatName(from: string | null | undefined, identity: Pick<ChatIdentityView, "names"> | null | undefined) {
  const name = from?.trim().toLowerCase();
  return Boolean(name && identity?.names.some((candidate) => candidate.trim().toLowerCase() === name));
}

export type ChangeableMessage = { id: number; from: string; metadata: string | null; role?: string | null; quickAction?: string | null; mine?: boolean };

/** Mirrors the server rules so the buttons only appear where they will work. The server still checks every request. */
export function chatMessageChangeRights(message: ChangeableMessage, identity: ChatIdentityView | null | undefined, scope: "channel" | "dm") {
  const none = { canEdit: false, canDelete: false };
  if (!identity || message.id <= 0) return none;
  if (message.quickAction !== undefined && message.quickAction !== null) return none;
  if (message.role !== undefined && message.role !== null && message.role !== "office" && message.role !== "agent") return none;
  if (chatMessageFlags(message.metadata).deleted) return none;
  const mine = message.mine ?? isMyChatName(message.from, identity);
  return { canEdit: mine, canDelete: mine || (scope === "channel" && identity.canModerate) };
}

// ── Shared actions (one place for edit/delete and the refreshes that follow) ───────────────────────────────

type SlackActions = {
  identity: ChatIdentityView | null;
  editMessage: (messageId: number, body: string) => Promise<boolean>;
  deleteMessage: (messageId: number) => Promise<boolean>;
};

const CommandChatSlackContext = createContext<SlackActions>({
  identity: null,
  editMessage: async () => false,
  deleteMessage: async () => false,
});

export function useCommandChatSlack() {
  return useContext(CommandChatSlackContext);
}

export function CommandChatSlackProvider({ identity, onNotice, children }: { identity: ChatIdentityView | null; onNotice: (message: string) => void; children: ReactNode }) {
  const utils = trpc.useUtils();
  const editMutation = trpc.opsChat.editChatMessage.useMutation();
  const deleteMutation = trpc.opsChat.deleteChatMessage.useMutation();
  const refresh = useCallback(() => {
    void utils.opsChat.listChannelMessages.invalidate();
    void utils.opsChat.getThreadReplies.invalidate();
    void utils.opsChat.listActiveThreads.invalidate();
    void utils.opsChat.directMessageConversation.invalidate();
    void utils.opsChat.directMessageInbox.invalidate();
    void utils.opsChat.searchTeamChat.invalidate();
  }, [utils]);
  const editAsync = editMutation.mutateAsync;
  const deleteAsync = deleteMutation.mutateAsync;
  const editMessage = useCallback(async (messageId: number, body: string) => {
    try {
      await editAsync({ messageId, body });
      refresh();
      return true;
    } catch (error) {
      onNotice(error instanceof Error && error.message ? error.message : "The message could not be edited. Please try again.");
      return false;
    }
  }, [editAsync, onNotice, refresh]);
  const deleteMessage = useCallback(async (messageId: number) => {
    try {
      await deleteAsync({ messageId });
      refresh();
      return true;
    } catch (error) {
      onNotice(error instanceof Error && error.message ? error.message : "The message could not be deleted. Please try again.");
      return false;
    }
  }, [deleteAsync, onNotice, refresh]);
  const value = useMemo(() => ({ identity, editMessage, deleteMessage }), [deleteMessage, editMessage, identity]);
  return <CommandChatSlackContext.Provider value={value}>{children}</CommandChatSlackContext.Provider>;
}

// ── Small pieces used by every message ─────────────────────────────────────────────────────────────────────

export function ChatEditedMark({ metadata }: { metadata: string | null | undefined }) {
  const { editedAt } = chatMessageFlags(metadata);
  if (!editedAt) return null;
  return <span className="ccc-live-edited" title={`Edited ${new Date(editedAt).toLocaleString()}`}>(edited)</span>;
}

export function ChatDeletedBody({ from, metadata }: { from: string; metadata: string | null | undefined }) {
  const { deletedBy } = chatMessageFlags(metadata);
  const removedByOther = deletedBy && deletedBy.trim().toLowerCase() !== from.trim().toLowerCase();
  return <p className="ccc-live-deleted-body">{DELETED_MESSAGE_TEXT}{removedByOther && <small> Removed by {deletedBy}</small>}</p>;
}

export function ChatMessageChangeTools({ message, scope, onEdit }: { message: ChangeableMessage; scope: "channel" | "dm"; onEdit: () => void }) {
  const { identity, deleteMessage } = useCommandChatSlack();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const rights = chatMessageChangeRights(message, identity, scope);
  if (!rights.canEdit && !rights.canDelete) return null;
  const mine = message.mine ?? isMyChatName(message.from, identity);
  if (confirming) {
    return <span className="ccc-live-delete-confirm" role="group" aria-label="Confirm delete">
      <span>{mine ? "Delete this message?" : `Delete ${message.from}'s message?`}</span>
      <button type="button" className="is-danger" disabled={pending} onClick={async () => {
        setPending(true);
        const done = await deleteMessage(message.id);
        setPending(false);
        if (done) setConfirming(false);
      }}>{pending ? <Loader2 className="animate-spin" /> : <Trash2 />}Delete</button>
      <button type="button" disabled={pending} onClick={() => setConfirming(false)}>Cancel</button>
    </span>;
  }
  return <>
    {rights.canEdit && <button type="button" className="ccc-live-edit-action" aria-label="Edit message" title="Edit" onClick={onEdit}><Pencil />Edit</button>}
    {rights.canDelete && <button type="button" className="ccc-live-delete-action" aria-label={mine ? "Delete message" : `Delete ${message.from}'s message`} title="Delete" onClick={() => setConfirming(true)}><Trash2 />Delete</button>}
  </>;
}

export function ChatMessageEditor({ messageId, initialBody, onDone }: { messageId: number; initialBody: string; onDone: () => void }) {
  const { editMessage } = useCommandChatSlack();
  const [value, setValue] = useState(initialBody);
  const [pending, setPending] = useState(false);
  const save = async () => {
    const body = value.trim();
    if (!body || pending) return;
    if (body === initialBody.trim()) { onDone(); return; }
    setPending(true);
    const saved = await editMessage(messageId, body);
    setPending(false);
    if (saved) onDone();
  };
  return <div className="ccc-live-message-editor">
    <textarea
      aria-label="Edit message"
      autoFocus
      maxLength={4000}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Escape") { event.preventDefault(); onDone(); }
        if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void save(); }
      }}
    />
    <div><small>Enter to save · Esc to cancel</small><button type="button" disabled={pending} onClick={onDone}>Cancel</button><button type="button" className="is-primary" disabled={pending || !value.trim()} onClick={() => void save()}>{pending && <Loader2 className="animate-spin" />}Save</button></div>
  </div>;
}

// ── Desktop alerts and the unread count in the browser tab ─────────────────────────────────────────────────

type DesktopAlert = { title: string; body: string; tag: string; onClick?: () => void };

function readAlertPreference() {
  try { return localStorage.getItem(DESKTOP_ALERTS_STORAGE_KEY) === "on"; } catch { return false; }
}

function writeAlertPreference(on: boolean) {
  try { localStorage.setItem(DESKTOP_ALERTS_STORAGE_KEY, on ? "on" : "off"); } catch { /* browser storage is optional */ }
}

export function useDesktopAlerts(onNotice: (message: string) => void) {
  const supported = typeof window !== "undefined" && "Notification" in window;
  const [permission, setPermission] = useState<NotificationPermission>(() => supported ? Notification.permission : "denied");
  const [wanted, setWanted] = useState(readAlertPreference);
  const enabled = supported && wanted && permission === "granted";
  const toggle = useCallback(async () => {
    if (!supported) { onNotice("This browser can't show desktop alerts."); return; }
    if (enabled) {
      writeAlertPreference(false);
      setWanted(false);
      onNotice("Desktop alerts are off.");
      return;
    }
    let next = Notification.permission;
    if (next === "default") {
      try { next = await Notification.requestPermission(); } catch { next = Notification.permission; }
    }
    setPermission(next);
    if (next !== "granted") {
      onNotice("Desktop alerts are blocked for this site. Allow notifications in the browser's site settings, then try again.");
      return;
    }
    writeAlertPreference(true);
    setWanted(true);
    onNotice("Desktop alerts are on. You'll get a pop-up while Command Chat is in the background.");
  }, [enabled, onNotice, supported]);
  const notify = useCallback((alert: DesktopAlert) => {
    if (!enabled) return false;
    if (document.visibilityState === "visible" && document.hasFocus()) return false;
    try {
      const popup = new Notification(alert.title, { body: alert.body.slice(0, 180), tag: alert.tag, silent: true });
      popup.onclick = () => {
        try { window.focus(); } catch { /* some browsers refuse focus */ }
        alert.onClick?.();
        popup.close();
      };
      return true;
    } catch {
      return false;
    }
  }, [enabled]);
  return { supported, enabled, permission, toggle, notify };
}

const UNREAD_PREFIX = /^\(\d+\+?\)\s*/;

export function unreadTabTitle(count: number, base = "Command Chat") {
  return count > 0 ? `(${count > 99 ? "99+" : count}) ${base}` : base;
}

/** "(3) Command Chat" while there is something unread; the earlier tab title comes back when the page closes. */
export function useUnreadTabTitle(count: number) {
  const previousRef = useRef<string | null>(null);
  useEffect(() => {
    previousRef.current = document.title.replace(UNREAD_PREFIX, "");
    return () => { if (previousRef.current !== null) document.title = previousRef.current; };
  }, []);
  useEffect(() => {
    document.title = unreadTabTitle(count);
  }, [count]);
}

export type AlertableChannelMessage = { id: number; from: string; body: string; quickAction: string | null; threadParentId: number | null; threadParentFrom: string | null };

/** Which new command-channel messages deserve a pop-up: a new lead, an @mention of me, or a reply in a thread I'm part of. */
export function channelDesktopAlerts(messages: readonly AlertableChannelMessage[], sinceId: number, identity: Pick<ChatIdentityView, "names"> | null, mentionPattern: RegExp | null) {
  const mine = (name: string | null | undefined) => isMyChatName(name, identity);
  const myThreads = new Set<number>();
  for (const message of messages) {
    if (message.threadParentId && mine(message.from)) myThreads.add(message.threadParentId);
    if (!message.threadParentId && mine(message.from)) myThreads.add(message.id);
  }
  const alerts: Array<{ kind: "lead" | "mention" | "thread"; message: AlertableChannelMessage }> = [];
  for (const message of [...messages].filter((item) => item.id > sinceId).sort((left, right) => left.id - right.id)) {
    if (message.quickAction === "new_lead") { alerts.push({ kind: "lead", message }); continue; }
    if (message.quickAction !== null || mine(message.from)) continue;
    if (mentionPattern && new RegExp(mentionPattern.source, mentionPattern.flags.replace("g", "")).test(message.body)) { alerts.push({ kind: "mention", message }); continue; }
    if (message.threadParentId && (mine(message.threadParentFrom) || myThreads.has(message.threadParentId))) alerts.push({ kind: "thread", message });
  }
  return alerts;
}

/** New private messages to me since the last look. The first look only remembers where things are. */
export function directMessageDesktopAlerts(previous: ReadonlyMap<string, number> | null, people: readonly DirectInboxPerson[]) {
  const next = new Map(people.map((person) => [person.key, person.lastMessage?.id ?? 0]));
  if (!previous) return { next, alerts: [] as DirectInboxPerson[] };
  const alerts = people.filter((person) => person.lastMessage && !person.lastMessage.mine && person.unread > 0 && person.lastMessage.id > (previous.get(person.key) ?? 0));
  return { next, alerts };
}

export function firstLine(body: string) {
  return body.split("\n").map((line) => line.replace(/[*_`]/g, "").trim()).find(Boolean) ?? "";
}

// ── Search ──────────────────────────────────────────────────────────────────────────────────────────────────

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function searchSnippet(body: string, term: string, size = 220) {
  if (body.length <= size) return body;
  const at = body.toLowerCase().indexOf(term.toLowerCase());
  const start = Math.max(0, Math.min(at < 0 ? 0 : at - Math.floor(size / 3), body.length - size));
  return `${start > 0 ? "…" : ""}${body.slice(start, start + size)}${start + size < body.length ? "…" : ""}`;
}

export function highlightSearchTerm(text: string, term: string): ReactNode {
  const clean = term.trim();
  if (!clean) return text;
  const parts = text.split(new RegExp(`(${escapeRegExp(clean)})`, "gi"));
  return parts.map((part, index) => index % 2 === 1 ? <mark className="ccc-live-search-hit" key={index}>{part}</mark> : part);
}

function whenLabel(ts: number) {
  const date = new Date(ts);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString([], { month: "short", day: "numeric", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" })}, ${time}`;
}

/** `title` / `subtitle`: the Baseboard board shows the panel as the prototype's "Search" side panel (owner, 2026-12-18). */
export function TeamChatSearchPanel({ onClose, onOpenResult, title, subtitle, startWords = "", board = null }: { onClose: () => void; onOpenResult: (result: TeamChatSearchResult) => void; title?: string; subtitle?: string; /** Words typed in the top bar search before opening this (command bar, 2026-12-22). */ startWords?: string;
  /** The board the search runs on (owner, 2026-12-28): its own messages are searched too. Null on Command Chat. */ board?: BoardRoomKey | null }) {
  const [query, setQuery] = useState(startWords);
  const [term, setTerm] = useState(startWords.trim());
  useEffect(() => {
    const timer = setTimeout(() => setTerm(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const ready = term.length >= 2;
  const { data: results = [], isFetching, isError } = trpc.opsChat.searchTeamChat.useQuery(board ? { query: term, board } : { query: term }, { enabled: ready, staleTime: 15_000, trpc: { context: { batch: "none" } } });
  return <section className={`ccc-live-team-search${title ? " is-panel" : ""}`} role="dialog" aria-label="Search team chat">
    {title && <div className="ccc-live-team-search-title"><h3>{title}</h3>{subtitle && <p>{subtitle}</p>}</div>}
    <header>
      <label><Search /><input autoFocus value={query} maxLength={100} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }} placeholder="Search team chat…" aria-label="Search team chat" /></label>
      <button type="button" aria-label="Close search" onClick={onClose}><X /></button>
    </header>
    <div className="ccc-live-team-search-results">
      {!ready ? <p className="ccc-live-team-search-note">{board ? "Type at least 2 letters. Searches this board, Command Chat, their threads and your own private messages." : "Type at least 2 letters. Searches the command channel, its threads and your own private messages."}</p>
        : isError ? <p className="ccc-live-team-search-note">Search isn&apos;t available right now. Please try again.</p>
        : isFetching && !results.length ? <p className="ccc-live-team-search-note"><Loader2 className="animate-spin" />Searching…</p>
        : !results.length ? <p className="ccc-live-team-search-note">No messages match “{term}”.</p>
        : results.map((result) => <button type="button" className="ccc-live-team-search-result" key={`${result.kind}-${result.id}`} onClick={() => onOpenResult(result)}>
          <span className="ccc-live-team-search-where">{result.kind === "dm" ? <><Lock />Private · {result.dmWithName ?? "Direct message"}</> : result.kind === "thread" ? <><MessageSquare />Thread reply{board ? ` · ${searchRoomLabel(result.channel)}` : ""}</> : <><MessageSquare />{board ? searchRoomLabel(result.channel) : "Command channel"}</>}</span>
          <span className="ccc-live-team-search-meta"><strong>{result.from}</strong><time>{whenLabel(result.ts)}</time></span>
          <p>{highlightSearchTerm(searchSnippet(result.body, term), term)}</p>
        </button>)}
    </div>
  </section>;
}

/** Which board a search result is on (owner, 2026-12-28): "Command Chat", or the board's name. */
export function searchRoomLabel(channel: string | null | undefined): string {
  if (!channel || channel === "command") return "Command Chat";
  return BOARD_TEAM_ROSTER[channel]?.label ?? "Command Chat";
}

// ── Private messages ────────────────────────────────────────────────────────────────────────────────────────

export type ChatPresence = "online" | "away" | "on-call" | "offline";

function ChatAvatar({ name, photoUrl }: { name: string; photoUrl: string | null }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
  return photoUrl ? <img src={photoUrl} alt={`${name} profile`} /> : <span>{initials}</span>;
}

function PresenceAvatar({ name, photoUrl, presence }: { name: string; photoUrl: string | null; presence: ChatPresence }) {
  return <span className="ccc-live-dm-avatar"><ChatAvatar name={name} photoUrl={photoUrl} /><i className={`ccc-live-dm-presence is-${presence}`} title={presence === "on-call" ? "On a call" : presence[0].toUpperCase() + presence.slice(1)} /></span>;
}

export function directMessagePreview(person: DirectInboxPerson) {
  if (!person.lastMessage) return "No messages yet";
  return `${person.lastMessage.mine ? "You: " : ""}${firstLine(person.lastMessage.body)}`;
}

export function DirectMessageList({ people, filter, loading, failed, activeKey, presenceByAgentId, onOpen }: {
  people: readonly DirectInboxPerson[];
  filter: string;
  loading: boolean;
  failed: boolean;
  activeKey: string | null;
  presenceByAgentId: ReadonlyMap<number, ChatPresence>;
  onOpen: (person: DirectInboxPerson) => void;
}) {
  const query = filter.trim().toLowerCase();
  const visible = query ? people.filter((person) => person.name.toLowerCase().includes(query)) : people;
  return <div className="ccc-conversation-list ccc-inbox-list ccc-live-sms-list ccc-live-dm-list" aria-label="Private messages">
    <p className="ccc-live-dm-privacy"><Lock />Private between the two of you</p>
    {visible.map((person) => {
      const ts = person.lastMessage?.ts ?? 0;
      const time = ts ? (Date.now() - ts < 86_400_000 ? new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" })) : "";
      return <button type="button" key={person.key} className={`ccc-live-sms-row ccc-live-dm-row ${activeKey === person.key ? "is-active" : ""} ${person.unread ? "has-unread" : ""}`} aria-label={`Private messages with ${person.name}${person.unread ? `, ${person.unread} unread` : ""}`} onClick={() => onOpen(person)}>
        <PresenceAvatar name={person.name} photoUrl={person.photoUrl} presence={presenceByAgentId.get(person.agentId) ?? "offline"} />
        <span className="ccc-live-sms-row-copy"><strong>{person.name}</strong><small>{directMessagePreview(person)}</small></span>
        <span className="ccc-live-sms-row-meta"><time>{time}</time>{person.unread > 0 ? <b className="ccc-live-dm-unread">{person.unread > 99 ? "99+" : person.unread}</b> : <i />}</span>
      </button>;
    })}
    {!visible.length && <p className="ccc-live-card-empty">{loading ? "Loading staff…" : failed ? "Private messages couldn't be loaded. Please try again." : query ? "No one matches your search." : "No other active staff yet."}</p>}
  </div>;
}

function messageMedia(value: string | null) {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [value];
  }
}

// ── Private-message upgrades (owner-approved 2026-12-25) ─────────────────────────────────────────────────────
// Reactions, replies that quote a message, day dividers, a "New messages" line, the other person's status in the
// header, messages grouped like Slack, and a new look. The server checks every rule (server/commandChatSlack.ts).

type DirectReaction = DirectMessageRow["reactions"][number];

/** "Active now", "On a call", "Away", "Last seen 2h ago" or "Offline". */
export function presenceLabel(presence: ChatPresence, lastSeenAt: number | null | undefined, now = Date.now()) {
  if (presence === "online") return "Active now";
  if (presence === "on-call") return "On a call";
  if (presence === "away") return "Away";
  if (!lastSeenAt || lastSeenAt > now) return "Offline";
  const minutes = Math.floor((now - lastSeenAt) / 60_000);
  if (minutes < 60) return `Last seen ${Math.max(minutes, 1)}m ago`;
  if (minutes < 24 * 60) return `Last seen ${Math.floor(minutes / 60)}h ago`;
  const seen = new Date(lastSeenAt);
  return `Last seen ${seen.toLocaleDateString([], { month: "short", day: "numeric", year: seen.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" })}`;
}

/** "Today", "Yesterday", or "Thursday, May 15" (with the year when it isn't this year). */
export function dmDayLabel(ts: number, now = Date.now()) {
  const day = new Date(ts);
  const today = new Date(now);
  if (day.toDateString() === today.toDateString()) return "Today";
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (day.toDateString() === yesterday.toDateString()) return "Yesterday";
  return day.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: day.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

export type DirectMessageLayoutRow<T> = { message: T; day: string | null; unreadBefore: boolean; grouped: boolean };

/** Where the day dividers and the "New messages" line go, and which messages sit under the one before. */
export function directMessageLayout<T extends { id: number; ts: number; from: string; mine: boolean; replyTo?: unknown }>(messages: readonly T[], unreadFromId: number | null, now = Date.now()): DirectMessageLayoutRow<T>[] {
  return messages.map((message, index) => {
    const previous = index > 0 ? messages[index - 1] : null;
    const newDay = !previous || new Date(previous.ts).toDateString() !== new Date(message.ts).toDateString();
    const unreadBefore = unreadFromId !== null && message.id === unreadFromId;
    const gap = previous ? message.ts - previous.ts : -1;
    const grouped = Boolean(previous) && !newDay && !unreadBefore && !message.replyTo
      && previous!.mine === message.mine && previous!.from === message.from && gap >= 0 && gap <= CHAT_GROUP_WINDOW_MS;
    return { message, day: newDay ? dmDayLabel(message.ts, now) : null, unreadBefore, grouped };
  });
}

/** Your reaction added or taken away at once, before the server answers. */
export function toggleReactionLocally(reactions: readonly DirectReaction[], emoji: string, myName: string): DirectReaction[] {
  const existing = reactions.find((reaction) => reaction.emoji === emoji);
  if (!existing) return [...reactions, { emoji, count: 1, names: [myName], mine: true }];
  if (!existing.mine) return reactions.map((reaction) => reaction === existing ? { ...reaction, count: reaction.count + 1, names: reaction.names.includes(myName) ? reaction.names : [...reaction.names, myName], mine: true } : reaction);
  return existing.count <= 1 ? reactions.filter((reaction) => reaction !== existing)
    : reactions.map((reaction) => reaction === existing ? { ...reaction, count: reaction.count - 1, names: reaction.names.filter((name) => name !== myName), mine: false } : reaction);
}

const timeOnly = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const fullWhen = (ts: number) => new Date(ts).toLocaleString([], { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });

function DirectMessageEntry({ message, grouped, focused, seen, photoUrl, mediaDisplayUrl, onOpenPhoto, onReaction, onReply, onJump }: {
  message: DirectMessageRow;
  grouped: boolean;
  focused: boolean;
  seen: boolean;
  photoUrl: string | null;
  mediaDisplayUrl: (url: string) => string;
  onOpenPhoto: (url: string) => void;
  onReaction: (emoji: string) => void;
  onReply: () => void;
  onJump: (messageId: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const flags = chatMessageFlags(message.metadata);
  const media = flags.deleted ? [] : messageMedia(message.mediaUrl).filter((url) => !isChatFileUrl(url));
  const files = flags.deleted ? [] : messageMedia(message.mediaUrl).filter(isChatFileUrl);
  const author = message.mine ? "You" : message.from;
  return <article id={`ccc-dm-message-${message.id}`} className={`dmx-msg ${message.mine ? "is-mine" : ""} ${grouped ? "is-grouped" : ""} ${focused ? "ccc-live-flash" : ""}`}>
    <div className="dmx-gutter">{grouped ? <time className="dmx-side-time" title={fullWhen(message.ts)}>{timeOnly(message.ts)}</time> : <span className="dmx-avatar"><ChatAvatar name={message.from} photoUrl={photoUrl} /></span>}</div>
    <div className="dmx-main">
      {!grouped && <div className="dmx-meta"><strong>{author}</strong><time title={fullWhen(message.ts)}>{timeOnly(message.ts)}</time><ChatEditedMark metadata={message.metadata} /></div>}
      {message.replyTo && <button type="button" className="dmx-quote" onClick={() => onJump(message.replyTo!.id)} aria-label={`Show the message from ${message.replyTo.from} this replies to`}><strong>{message.replyTo.from}</strong><span>{firstLine(message.replyTo.body) || "Photo"}</span></button>}
      {flags.deleted ? <ChatDeletedBody from={message.from} metadata={message.metadata} />
        : editing ? <ChatMessageEditor messageId={message.id} initialBody={message.body} onDone={() => setEditing(false)} />
        : <p className="dmx-body"><FormattedChatBody body={message.body} />{grouped && <ChatEditedMark metadata={message.metadata} />}</p>}
      {media.length > 0 && <div className="ccc-live-message-media dmx-media">{media.map((url) => <button type="button" key={url} onClick={() => onOpenPhoto(url)} aria-label="Open photo"><img src={mediaDisplayUrl(url)} alt="Photo in private message" /></button>)}</div>}
      <ChatFileList urls={files} />
      {!flags.deleted && message.reactions.length > 0 && <div className="dmx-reactions">
        {message.reactions.map((reaction) => <button type="button" key={reaction.emoji} className={`dmx-reaction ${reaction.mine ? "is-mine" : ""}`} aria-pressed={reaction.mine} title={reaction.names.join(", ")} aria-label={`${reaction.emoji} ${reaction.count}: ${reaction.names.join(", ")}`} onClick={() => onReaction(reaction.emoji)}><span>{reaction.emoji}</span><b>{reaction.count}</b></button>)}
        <ReactionPicker onPick={onReaction} />
      </div>}
      {seen && <p className="ccc-live-seen-by">Seen</p>}
    </div>
    {!editing && !flags.deleted && <div className="dmx-tools" role="toolbar" aria-label="Message actions">
      <button type="button" className="dmx-tool" aria-label="React with 👍" title="👍" onClick={() => onReaction("👍")}>👍</button>
      <button type="button" className="dmx-tool" aria-label="React with ✅" title="✅" onClick={() => onReaction("✅")}>✅</button>
      <ReactionPicker onPick={onReaction} />
      <button type="button" className="dmx-tool dmx-reply-action" aria-label="Reply" title="Reply" onClick={onReply}><Reply /></button>
      <ChatMessageChangeTools message={message} scope="dm" onEdit={() => setEditing(true)} />
    </div>}
  </article>;
}

export function DirectMessagePanel({ withKey, person, presence, lastSeenAt = null, myPhotoUrl = null, focusMessageId, mediaDisplayUrl, onClose, onOpenPhoto, onNotice }: {
  withKey: string;
  person: DirectInboxPerson | null;
  presence: ChatPresence;
  /** When the other person was last active, for "Last seen 2h ago". */
  lastSeenAt?: number | null;
  /** Your own photo, beside your messages. */
  myPhotoUrl?: string | null;
  focusMessageId: number | null;
  mediaDisplayUrl: (url: string) => string;
  onClose: () => void;
  onOpenPhoto: (url: string) => void;
  onNotice: (message: string) => void;
}) {
  const utils = trpc.useUtils();
  const { data, isLoading, isError } = trpc.opsChat.directMessageConversation.useQuery({ withKey }, { refetchInterval: 30_000, refetchIntervalInBackground: false, trpc: { context: { batch: "none" } } });
  const send = trpc.opsChat.sendDirectMessage.useMutation();
  const markRead = trpc.opsChat.markDirectMessagesRead.useMutation();
  const react = trpc.opsChat.toggleDirectMessageReaction.useMutation();
  // Command Chat part 2 (owner-approved 2026-12-12): files, "Seen" and "Typing…" in private messages.
  const { upload, uploading } = useChatAttachmentUpload(onNotice);
  const { identity } = useCommandChatSlack();
  const [draft, setDraft] = useState("");
  const [photos, setPhotos] = useState<string[]>([]);
  const [replyTo, setReplyTo] = useState<DirectMessageRow | null>(null);
  const [jumpId, setJumpId] = useState<number | null>(null);
  // Where the "New messages" line goes: worked out once when the conversation opens, then kept while it is open.
  const [unreadFromId, setUnreadFromId] = useState<number | null | undefined>(undefined);
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState === "visible");
  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const markedRef = useRef(0);
  const scrolledRef = useRef(false);
  const messages = data?.messages ?? [];
  const latestId = messages.at(-1)?.id ?? 0;
  const name = data?.with.name ?? person?.name ?? "Teammate";
  const firstName = name.split(" ")[0];
  const photoUrl = data?.with.photoUrl ?? person?.photoUrl ?? null;
  const canSend = data ? data.with.active : true;
  const typingKey = identity && data ? `dm:${[identity.key, data.with.key].sort().join("::")}` : "";
  const typing = useTypingSender(typingKey);
  const typers = useTypers(typingKey, Boolean(typingKey));
  const { data: seenData } = trpc.opsChat.directMessageSeen.useQuery({ withKey }, { enabled: messages.some((message) => message.mine), refetchInterval: visible ? 20_000 : false, refetchIntervalInBackground: false, trpc: { context: { batch: "background" } } });
  const myLatestId = [...messages].reverse().find((message) => message.mine && !chatMessageFlags(message.metadata).deleted)?.id ?? 0;
  const seenMessageId = myLatestId && (seenData?.theirLastReadId ?? 0) >= myLatestId ? myLatestId : 0;
  const rows = useMemo(() => directMessageLayout(messages, unreadFromId ?? null), [messages, unreadFromId]);
  // The server keeps at most the latest 300; fewer means the whole conversation is here.
  const wholeConversation = Boolean(data) && messages.length < 300;

  useEffect(() => {
    setDraft("");
    setPhotos([]);
    setReplyTo(null);
    setUnreadFromId(undefined);
    markedRef.current = 0;
    scrolledRef.current = false;
  }, [withKey]);

  useEffect(() => {
    if (unreadFromId !== undefined || !data) return;
    setUnreadFromId(firstUnreadMessageId(data.messages, data.myLastReadId ?? null));
  }, [data, unreadFromId]);

  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  // Reading the conversation while it is on screen marks it read.
  const markReadAsync = markRead.mutateAsync;
  useEffect(() => {
    if (!visible || !latestId || latestId <= markedRef.current || unreadFromId === undefined) return;
    markedRef.current = latestId;
    void markReadAsync({ withKey, lastMessageId: latestId }).then(() => utils.opsChat.directMessageInbox.invalidate()).catch(() => { markedRef.current = 0; });
  }, [latestId, markReadAsync, utils, visible, withKey, unreadFromId]);

  // Opening: to a message you were sent to, else the "New messages" line, else the latest message.
  useEffect(() => {
    const list = listRef.current;
    if (!list || unreadFromId === undefined) return;
    const frame = requestAnimationFrame(() => {
      const target = focusMessageId ? document.getElementById(`ccc-dm-message-${focusMessageId}`) : null;
      const unread = !scrolledRef.current && unreadFromId ? list.querySelector(".dmx-unread") : null;
      if (target) target.scrollIntoView({ block: "center" });
      else if (unread) unread.scrollIntoView({ block: "start" });
      else list.scrollTop = list.scrollHeight;
      scrolledRef.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [focusMessageId, latestId, messages.length, unreadFromId]);

  const jumpTo = (messageId: number) => {
    const target = document.getElementById(`ccc-dm-message-${messageId}`);
    if (!target) { onNotice("That message is older than what's shown here."); return; }
    target.scrollIntoView({ block: "center", behavior: "smooth" });
    setJumpId(null);
    requestAnimationFrame(() => setJumpId(messageId));
  };

  const toggleReaction = (message: DirectMessageRow, emoji: string) => {
    const myName = identity?.name ?? "You";
    utils.opsChat.directMessageConversation.setData({ withKey }, (current) => current && ({
      ...current,
      messages: current.messages.map((row) => row.id === message.id ? { ...row, reactions: toggleReactionLocally(row.reactions, emoji, myName) } : row),
    }));
    react.mutate({ messageId: message.id, emoji }, {
      onError: (error) => onNotice(error.message || "That reaction couldn't be saved. Please try again."),
      onSettled: () => { void utils.opsChat.directMessageConversation.invalidate({ withKey }); },
    });
  };

  const startReply = (message: DirectMessageRow) => {
    setReplyTo(message);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const resize = (element: HTMLTextAreaElement | null) => {
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 180)}px`;
  };

  const submit = () => {
    const body = draft.trim();
    if (send.isPending || !canSend || (!body && !photos.length)) return;
    typing.stop();
    send.mutate({ toKey: withKey, body, mediaUrl: photos.length ? JSON.stringify(photos) : undefined, replyToId: replyTo?.id }, {
      onSuccess: () => {
        setDraft("");
        setPhotos([]);
        setReplyTo(null);
        setUnreadFromId(null);
        requestAnimationFrame(() => resize(inputRef.current));
        void utils.opsChat.directMessageConversation.invalidate({ withKey });
        void utils.opsChat.directMessageInbox.invalidate();
      },
      onError: (error) => onNotice(error.message || "Message could not be sent. Please try again."),
    });
  };

  const attach = async (file: File | undefined) => {
    if (!file) return;
    if (photos.length >= MAX_DIRECT_MESSAGE_PHOTOS) { onNotice(`Up to ${MAX_DIRECT_MESSAGE_PHOTOS} photos or files per message.`); return; }
    const url = await upload(file, photos);
    if (url) setPhotos((current) => [...current, url]);
  };

  return <section className="ccc-live-thread-panel ccc-live-dm-panel dmx-panel" aria-label={`Private messages with ${name}`}>
    <header className="dmx-header">
      <div><PresenceAvatar name={name} photoUrl={photoUrl} presence={presence} /><span><span className="dmx-title"><strong>{name}</strong><em className={`dmx-status is-${presence}`}><i aria-hidden="true" />{presenceLabel(presence, lastSeenAt)}</em></span><small><Lock />Private · only the two of you can see this</small></span></div>
      <StaffCallButton withKey={data?.with.key ?? withKey} name={name} canCall={Boolean(data?.with.active)} onNotice={onNotice} />
      <button type="button" aria-label="Close private messages" onClick={onClose}><X /></button>
    </header>
    <div className="dmx-list" ref={listRef}>
      {isLoading ? <div className="ccc-live-empty"><Loader2 className="animate-spin" />Loading messages…</div>
        : isError ? <div className="ccc-live-empty">These messages couldn&apos;t be loaded. Please try again.</div>
        : <>
          {wholeConversation && <div className="dmx-intro">
            <span className="dmx-intro-avatar"><ChatAvatar name={name} photoUrl={photoUrl} /></span>
            <strong>{name}</strong>
            <p>{messages.length ? <>This is the start of your private conversation with {firstName}. Only the two of you can see it.</> : <><MessageSquare />No messages yet. Say hello to {firstName}.</>}</p>
          </div>}
          {rows.map(({ message, day, unreadBefore, grouped }) => <React.Fragment key={message.id}>
            {day && <div className="dmx-day" role="separator" aria-label={day}><span>{day}</span></div>}
            {unreadBefore && <div className="dmx-unread" role="separator" aria-label="New messages"><span>New</span></div>}
            <DirectMessageEntry message={message} grouped={grouped} focused={message.id === focusMessageId || message.id === jumpId} seen={message.id === seenMessageId}
              photoUrl={message.mine ? myPhotoUrl : photoUrl} mediaDisplayUrl={mediaDisplayUrl} onOpenPhoto={onOpenPhoto}
              onReaction={(emoji) => toggleReaction(message, emoji)} onReply={() => startReply(message)} onJump={jumpTo} />
          </React.Fragment>)}
        </>}
    </div>
    <TypingLine typers={typers.names} agents={typers.agents} photoFor={(typer) => typer === name ? photoUrl : null} />
    {!canSend && <p className="ccc-live-dm-inactive">{name} is no longer on the active staff list, so new messages can&apos;t be sent.</p>}
    <footer className="ccc-live-dm-composer dmx-composer">
      {replyTo && <div className="dmx-replying"><Reply /><span>Replying to <strong>{replyTo.mine ? "yourself" : replyTo.from}</strong><em>{firstLine(replyTo.body)}</em></span><button type="button" aria-label="Cancel reply" onClick={() => setReplyTo(null)}><X /></button></div>}
      {photos.length > 0 && <div className="ccc-live-attachments">{photos.map((url) => <PendingAttachment key={url} url={url} displayUrl={mediaDisplayUrl} onRemove={() => setPhotos((current) => current.filter((item) => item !== url))} />)}</div>}
      <div className="dmx-box">
        <textarea ref={inputRef} rows={1} value={draft} disabled={!canSend} maxLength={4000} aria-label={`Message ${name}`}
          onChange={(event) => { setDraft(event.target.value); resize(event.target); if (event.target.value.trim()) typing.typed(); }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submit(); }
            else if (event.key === "Escape" && replyTo) { event.preventDefault(); setReplyTo(null); }
          }} placeholder={`Message ${firstName}…`} />
        <div className="dmx-box-row">
          <button type="button" className="ccc-live-dm-attach dmx-icon" aria-label="Attach photo or file" title="Attach photo or file" disabled={!canSend || uploading} onClick={() => fileRef.current?.click()}>{uploading ? <Loader2 className="animate-spin" /> : <Paperclip />}</button>
          <small className="dmx-hint">Enter to send · Shift+Enter for a new line</small>
          <button type="button" className="dmx-send" aria-label="Send private message" disabled={!canSend || send.isPending || (!draft.trim() && !photos.length)} onClick={submit}>{send.isPending ? <Loader2 className="animate-spin" /> : <Send />}</button>
        </div>
      </div>
      <input ref={fileRef} type="file" accept={CHAT_ATTACH_ACCEPT} className="ccc-live-file-input" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void attach(file); }} />
    </footer>
  </section>;
}
