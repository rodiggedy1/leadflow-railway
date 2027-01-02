/**
 * Mention cards (owner-approved 2026-12-26, look approved on the "Mention alerts" demo).
 *
 * When a teammate (or an AI teammate) writes @you in Command Chat or one of its threads, a card slides in at the top
 * right of every Baseboard page and the classic Command Chat page. It stays until you press Open (jumps to the message
 * or thread) or Dismiss. The newest is a full card, the next two are rows, the rest wait behind "+N more".
 * Two or more that came in while LeadFlow was in the background show as one "While you were away" card.
 * While LeadFlow is in the background the tab title flashes "(N) @ Mentioned you".
 * A short mention sound plays once per new mention (one tab only; the mute button silences it), and the super-alert
 * alarm plays when a super alert comes in (same rules).
 *
 * Quieter, the Slack way (owner-approved 2027-01-02): an AI teammate's @you makes no sound and no card (it waits in the
 * bell); a mention you are already looking at (Command Chat on screen, or its thread open) needs no sound and no card and
 * counts as seen; mentions close together ring once and show as one "N new mentions" card. Super alerts are unchanged.
 *
 * Read-only: it uses the queries the bell and Command Chat already use. "Seen" is the browser-storage key Command Chat
 * and the bell share, so opening a mention in one place clears it everywhere in this browser.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { navigate, usePathname, useSearch } from "wouter/use-browser-location";
import { trpc } from "@/lib/trpc";
import { MENTION_SOUND_ON, SUPER_ALERT_SOUND_ON } from "@/lib/alertSounds";
import { BOARD_HREF, initialsOf, mentionSeenKey } from "@/baseboard/utilityModel";
import { showBoard } from "@/baseboard/boardNav";
import { InArrivalSlot } from "@/baseboard/arrivalStack";
import {
  MENTION_CARDS_SHOWN, MENTION_SOUND_KEY, OPEN_MENTION_EVENT, SUPER_ALERT_SOUND_KEY, awayGroup, burstGroup, claimSound, findFollowAlerts, findMentionAlerts, followHandledKey, handledKey, type FollowedReply,
  loudAlerts, mentionTabTitle, mentionWhen, nextSeenId, readHandled, ringAllowed, watchingMention, writeHandled, type FeedMessage, type MentionAlert, type MentionView, type OpenMentionDetail,
} from "@/lib/mentionAlertsModel";
import "./mention-alerts.css";

const QUIET = { retry: false, throwOnError: false } as const;
const MUTE_KEY = "ops_notification_muted"; // the existing mute button (useNotificationSound)
const SUPER_ALERT_URL = "/sound_super_alert.wav";

const storage = () => { try { return window.localStorage; } catch { return null; } };
const muted = () => { try { return window.localStorage.getItem(MUTE_KEY) === "true"; } catch { return false; } };
const readSeen = (key: string): number | null => {
  try { const raw = window.localStorage.getItem(key); return raw === null ? null : (Number.parseInt(raw, 10) || 0); } catch { return null; }
};

// A short rising "ta-da-ding", different from the new-lead chime. Made in the browser, no sound file.
let audioContext: AudioContext | null = null;
function playMentionSound() {
  if (!MENTION_SOUND_ON || muted()) return;
  try {
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return;
    audioContext = audioContext ?? new Context();
    if (audioContext.state === "suspended") void audioContext.resume().catch(() => undefined);
    const start = audioContext.currentTime;
    for (const [frequency, delay] of [[784, 0], [988, 0.09], [1319, 0.18]] as const) {
      const tone = audioContext.createOscillator(), gain = audioContext.createGain();
      tone.type = "triangle";
      tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start + delay);
      gain.gain.linearRampToValueAtTime(0.14, start + delay + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, start + delay + 0.35);
      tone.connect(gain).connect(audioContext.destination);
      tone.start(start + delay);
      tone.stop(start + delay + 0.4);
    }
  } catch { /* no sound in this browser: the card still shows */ }
}
function playSuperAlertSound() {
  if (!SUPER_ALERT_SOUND_ON || muted()) return;
  try {
    const audio = new Audio(SUPER_ALERT_URL);
    audio.volume = 0.85;
    void audio.play().catch(() => undefined);
  } catch { /* sound is optional */ }
}

/** Opens the mention: in Command Chat when it is on this page, otherwise on the Command Chat board with the thread open. */
export function openMention(alert: Pick<MentionAlert, "id" | "parentId">) {
  const detail: OpenMentionDetail = { messageId: alert.id, parentId: alert.parentId };
  const handledHere = !window.dispatchEvent(new CustomEvent(OPEN_MENTION_EVENT, { detail, cancelable: true }));
  if (!handledHere) showBoard(`${BOARD_HREF}?thread=${alert.parentId ?? alert.id}`, navigate);
}

function Face({ name, photo, small = false }: { name: string; photo: string | null; small?: boolean }) {
  return photo ? <img className={`ma-face-pic${small ? " is-small" : ""}`} src={photo} alt="" aria-hidden="true" />
    : <span className={`ma-face-pic${small ? " is-small" : ""}`} aria-hidden="true">{initialsOf(name)}</span>;
}

function XIcon() {
  return <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>;
}

export function MentionAlertLayer() {
  const me = trpc.agents.me.useQuery(undefined, { ...QUIET, refetchOnWindowFocus: false, staleTime: 5 * 60_000 });
  const signedIn = Boolean((me.data as { id?: number | string } | null | undefined)?.id);
  const profile = trpc.opsChat.getMyProfile.useQuery(undefined, { ...QUIET, refetchOnWindowFocus: false, staleTime: 5 * 60_000, enabled: signedIn });
  const feed = trpc.opsChat.listChannelMessages.useQuery({ channel: "command" }, { ...QUIET, enabled: signedIn, staleTime: 20_000, refetchInterval: 30_000, refetchOnWindowFocus: true });
  const photos = trpc.opsChat.getAllAgentPhotoMap.useQuery(undefined, { ...QUIET, refetchOnWindowFocus: false, staleTime: 5 * 60_000, enabled: signedIn });
  // Followed threads' new replies: the same request as the sidebar's Threads number (one request for both).
  const followed = trpc.opsChat.threadsUnreadCount.useQuery(undefined, { ...QUIET, enabled: signedIn, staleTime: 30_000, refetchInterval: 30_000 });
  const superAlerts = trpc.opsChat.getPendingSuperAlerts.useQuery(undefined, { ...QUIET, enabled: signedIn, staleTime: 0, refetchInterval: 10_000 });

  const callerName = (me.data as { name?: string } | null | undefined)?.name || "MIB Team";
  const profileName = (profile.data as { name?: string } | null | undefined)?.name ?? "";
  const seenKey = mentionSeenKey(callerName);
  const doneKey = handledKey(callerName);
  const photoMap = (photos.data as { photos?: Record<string, string | null> } | undefined)?.photos ?? {};

  // Re-read the shared "seen" and "handled" marks: every 15 seconds (Command Chat may move "seen" in this tab) and at
  // once when another tab changes them.
  const [now, setNow] = useState(() => Date.now());
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => { setNow(Date.now()); setVersion((value) => value + 1); }, 15_000);
    const onStorage = (event: StorageEvent) => { if (event.key === seenKey || event.key === doneKey) setVersion((value) => value + 1); };
    window.addEventListener("storage", onStorage);
    return () => { window.clearInterval(timer); window.removeEventListener("storage", onStorage); };
  }, [seenKey, doneKey]);

  const messages = (feed.data ?? []) as unknown as FeedMessage[];
  // Never anything from before LeadFlow knew where you were: with no "seen" mark yet, the newest message at the start counts.
  const baseline = useRef<number | null>(null);
  const storedSeen = useMemo(() => readSeen(seenKey), [seenKey, version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (storedSeen === null && baseline.current === null && messages.length) baseline.current = Math.max(...messages.map((message) => message.id));
  const seenId = storedSeen ?? baseline.current ?? Number.MAX_SAFE_INTEGER;
  const handled = useMemo(() => readHandled(storage(), doneKey), [doneKey, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const alerts = useMemo(() => signedIn && feed.data
    ? findMentionAlerts({ messages, myNames: [callerName, profileName], seenId, handled, now })
    : [], [signedIn, feed.data, messages, callerName, profileName, seenId, handled, now]);

  // Mark mentions handled (Open or Dismiss), and move the shared "seen" mark as far as it can go.
  const finish = useCallback((ids: readonly number[]) => {
    const next = new Set(readHandled(storage(), doneKey));
    ids.forEach((id) => next.add(id));
    writeHandled(storage(), doneKey, next);
    const seen = nextSeenId(alerts, next, readSeen(seenKey) ?? baseline.current ?? 0);
    try { if (seen > (readSeen(seenKey) ?? 0)) window.localStorage.setItem(seenKey, String(seen)); } catch { /* browser storage is optional */ }
    setVersion((value) => value + 1);
  }, [alerts, doneKey, seenKey]);

  // What's on screen: a mention you are already looking at needs no sound and no card, and counts as seen at once.
  const path = usePathname();
  const search = useSearch();
  const [focus, setFocus] = useState(() => ({ visible: document.visibilityState === "visible", focused: document.hasFocus() }));
  useEffect(() => {
    const update = () => setFocus({ visible: document.visibilityState === "visible", focused: document.hasFocus() });
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    document.addEventListener("visibilitychange", update);
    return () => { window.removeEventListener("focus", update); window.removeEventListener("blur", update); document.removeEventListener("visibilitychange", update); };
  }, []);
  const view: MentionView = { ...focus, path, thread: Number(new URLSearchParams(search).get("thread")) || null };
  const loud = loudAlerts(alerts);
  const watched = loud.filter((alert) => watchingMention(alert, view));
  const shown = loud.filter((alert) => !watched.includes(alert));
  const watchedKey = watched.map((alert) => alert.id).join(",");
  useEffect(() => { if (watchedKey) finish(watchedKey.split(",").map(Number)); }, [watchedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Thread follow cards: only replies that come in after LeadFlow opened; Open or Dismiss hides them in this browser.
  const followDoneKey = followHandledKey(callerName);
  const followKnown = useRef<Set<number> | null>(null);
  const followedList = ((followed.data as { replies?: FollowedReply[] } | undefined)?.replies) ?? [];
  if (followKnown.current === null && followed.isFetched) followKnown.current = new Set(followedList.map((reply) => reply.replyId));
  const followDone = useMemo(() => readHandled(storage(), followDoneKey), [followDoneKey, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const followAlerts = signedIn && followKnown.current ? findFollowAlerts(followedList, followKnown.current, followDone) : [];
  const finishFollow = (ids: readonly number[]) => {
    const next = new Set(readHandled(storage(), followDoneKey));
    ids.forEach((id) => next.add(id));
    writeHandled(storage(), followDoneKey, next);
    setVersion((value) => value + 1);
  };
  const openFollow = (reply: FollowedReply) => {
    finishFollow([reply.replyId]);
    if (reply.channel === "command") openMention({ id: reply.replyId, parentId: reply.parentId });
    else showBoard(reply.boardHref, navigate);
  };

  // New mentions: one sound per burst (a person's mention you aren't looking at; never an AI teammate's). "While you were
  // away": two or more that arrived while the tab was in the background, or were waiting when LeadFlow opened.
  const shownKey = shown.map((alert) => alert.id).join(",");
  const known = useRef<Set<number> | null>(null);
  const arrivedHidden = useRef<Set<number>>(new Set());
  const [awayIds, setAwayIds] = useState<Set<number>>(new Set());
  useEffect(() => {
    if (!signedIn || !feed.data) return;
    const ids = alerts.map((alert) => alert.id);
    if (known.current === null) {
      known.current = new Set(ids);
      if (ids.length >= 2) setAwayIds(new Set(ids));
      return;
    }
    const loudIds = new Set(shownKey ? shownKey.split(",").map(Number) : []);
    const fresh = ids.filter((id) => !known.current!.has(id));
    fresh.forEach((id) => known.current!.add(id));
    const ringing = fresh.filter((id) => loudIds.has(id));
    if (!ringing.length) return;
    if (document.visibilityState === "hidden") ringing.forEach((id) => arrivedHidden.current.add(id));
    if (claimSound(storage(), MENTION_SOUND_KEY, Math.max(...ringing)) && ringAllowed(storage(), Date.now())) playMentionSound();
  }, [alerts, feed.data, signedIn, shownKey]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const arrived = arrivedHidden.current;
      arrivedHidden.current = new Set();
      if (arrived.size >= 2) setAwayIds((current) => new Set([...Array.from(current), ...Array.from(arrived)]));
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  // Super alerts: the alarm once per new alert (none for what was already waiting when the page opened).
  const superKnown = useRef<Set<number> | null>(null);
  useEffect(() => {
    const list = (superAlerts.data ?? []) as Array<{ id: number }>;
    if (!superAlerts.isFetched) return;
    if (superKnown.current === null) { superKnown.current = new Set(list.map((alert) => alert.id)); return; }
    const fresh = list.map((alert) => alert.id).filter((id) => !superKnown.current!.has(id));
    fresh.forEach((id) => superKnown.current!.add(id));
    if (fresh.length && claimSound(storage(), SUPER_ALERT_SOUND_KEY, Math.max(...fresh))) playSuperAlertSound();
  }, [superAlerts.data, superAlerts.isFetched]);

  // The tab title flashes while LeadFlow is in the background and a mention is waiting (steady with reduced motion).
  const waiting = shown.length;
  useEffect(() => {
    if (!waiting) return;
    const mine = mentionTabTitle(waiting);
    const calm = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let base: string | null = null;
    let on = false;
    const show = (flag: boolean) => {
      if (flag) { if (document.title !== mine) { base = document.title; document.title = mine; } }
      else if (document.title === mine && base !== null) document.title = base;
    };
    const tick = () => {
      if (document.visibilityState === "hidden") { on = calm ? true : !on; show(on); }
      else { on = false; show(false); }
    };
    tick();
    const timer = window.setInterval(tick, 1_300);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); show(false); };
  }, [waiting]);

  const [expanded, setExpanded] = useState(false);
  const away = awayGroup(shown, awayIds);
  const awaySet = new Set(away.map((alert) => alert.id));
  const single = shown.filter((alert) => !awaySet.has(alert.id));
  // Several that came in close together: one "N new mentions" card.
  const burst = burstGroup(single);
  const burstSet = new Set(burst.map((alert) => alert.id));
  const cards = single.filter((alert) => !burstSet.has(alert.id));
  const lead = cards[0] ?? null;
  const rows = cards.slice(1, expanded ? undefined : MENTION_CARDS_SHOWN);
  const more = Math.max(0, cards.length - MENTION_CARDS_SHOWN);
  useEffect(() => { if (!more) setExpanded(false); }, [more]);

  const open = (alert: MentionAlert) => { finish([alert.id]); openMention(alert); };
  const photoFor = (name: string) => photoMap[name] ?? null;
  if (!signedIn || (!lead && !away.length && !burst.length && !followAlerts.length)) return null;

  const since = (group: readonly MentionAlert[]) => new Date(Math.min(...group.map((alert) => alert.ts)))
    .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
  const groupCard = (group: readonly MentionAlert[], title: string) => (
    <div className="ma-card ma-away">
      <div className="ma-away-head">
        <span className="ma-away-icon" aria-hidden="true">@</span>
        <div><strong>{title}</strong><small>{group.length} mentions since {since(group)}</small></div>
      </div>
      {group.slice(0, MENTION_CARDS_SHOWN).map((alert) => (
        <button type="button" key={alert.id} className="ma-away-row" onClick={() => open(alert)}>
          <Face name={alert.from} photo={photoFor(alert.from)} small />
          <span className="ma-row-text"><span className="ma-row-top"><strong>{alert.from}</strong><small>{mentionWhen(alert.ts, now)}</small></span><span className="ma-row-body">{alert.text}</span></span>
        </button>
      ))}
      <div className="ma-actions ma-away-foot">
        <button type="button" className="ma-open" onClick={() => { finish(group.map((alert) => alert.id)); openMention(group[0]!); }}>Open all</button>
        <button type="button" className="ma-ghost" onClick={() => finish(group.map((alert) => alert.id))}>Dismiss</button>
      </div>
    </div>
  );
  return (
    // In the boards' arrival column (owner-approved 2026-12-31), under new-lead cards and above new-text cards.
    <InArrivalSlot slot="mentions">
    <section className={`ma-stack${expanded ? " is-open" : ""}`} aria-label="Mentions" aria-live="polite">
      {away.length ? groupCard(away, "While you were away") : null}
      {burst.length ? groupCard(burst, `${burst.length} new mentions`) : null}
      {lead ? (
        <article className="ma-card" key={lead.id}>
          <div className="ma-head">
            <span className="ma-face"><Face name={lead.from} photo={photoFor(lead.from)} /><span className="ma-at" aria-hidden="true">@</span></span>
            <div className="ma-head-text">
              <div className="ma-title"><strong>{lead.from} mentioned you</strong><small>{mentionWhen(lead.ts, now)}</small></div>
              <div className="ma-where">{lead.where}</div>
            </div>
          </div>
          <p className="ma-body">{lead.text}</p>
          <div className="ma-actions">
            <button type="button" className="ma-open" onClick={() => open(lead)}>Open</button>
            <button type="button" className="ma-ghost" onClick={() => finish([lead.id])}>Dismiss</button>
          </div>
        </article>
      ) : null}
      {rows.map((alert) => (
        <div className="ma-row" key={alert.id}>
          <button type="button" className="ma-row-open" aria-label={`Open ${alert.from}'s mention`} onClick={() => open(alert)}>
            <Face name={alert.from} photo={photoFor(alert.from)} small />
            <span className="ma-row-text"><span className="ma-row-top"><strong>{alert.from}</strong><small>{mentionWhen(alert.ts, now)}</small></span><span className="ma-row-body">{alert.text}</span></span>
          </button>
          <button type="button" className="ma-x" aria-label={`Dismiss ${alert.from}'s mention`} onClick={() => finish([alert.id])}><XIcon /></button>
        </div>
      ))}
      {followAlerts.map((reply) => (
        <div className="ma-row ma-follow" key={`follow-${reply.replyId}`}>
          <button type="button" className="ma-row-open" aria-label={`Open the thread ${reply.from} replied in`} onClick={() => openFollow(reply)}>
            <Face name={reply.from} photo={photoFor(reply.from)} small />
            <span className="ma-row-text">
              <span className="ma-row-top"><strong>{reply.from} replied in a thread</strong><small>{mentionWhen(reply.ts, now)}</small></span>
              <span className="ma-follow-where">{reply.title}</span>
              <span className="ma-row-body">{reply.body}</span>
            </span>
          </button>
          <button type="button" className="ma-x" aria-label={`Dismiss ${reply.from}'s reply`} onClick={() => finishFollow([reply.replyId])}><XIcon /></button>
        </div>
      ))}
      {more ? (
        <button type="button" className="ma-more" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
          {expanded ? "Show fewer" : `+${more} more mention${more === 1 ? "" : "s"} · See all`}
        </button>
      ) : null}
    </section>
    </InArrivalSlot>
  );
}

