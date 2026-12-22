// The morning meeting's live cards (owner-approved 2026-12-20, server/maya/meetingCards.ts): small pure rules for the
// Live / Done tabs, kept here so tests can check them. The cards show real records looked up now; their buttons only open
// the screens the office already uses (in a new tab, so the call keeps going).
import { visitClock, visitDay } from "./cardContext";

export type CleaningCardItem = { kind: "cleaning"; jobId: number; bookingId: number | null; customerName: string; phone: string | null; date: string;
  serviceDateTime: string | null; service: string | null; team: string | null; priceCents: number | null; frequency: string | null; status: string; note: string | null };
export type CustomerCardItem = { kind: "customer"; phone: string; name: string; next: CleaningCardItem | null; note: string | null };
export type LeadCardItem = { kind: "lead"; phone: string; name: string; source: string | null; since: string | null; status: string | null;
  last: { fromCustomer: boolean; text: string; at: string | null } | null; note: string | null };
export type CardItemView = CleaningCardItem | CustomerCardItem | LeadCardItem;
export type MeetingCardView = { id: string; teammate: string; teammateKey: string; at: number; source: "update" | "answer"; title: string | null; why: string | null; tag: string | null; items: CardItemView[] };
export type MeetingDoneView = { id: string; teammate: string; teammateKey: string; at: number; text: string };
export type MeetingFeedView = { ended: boolean; updates: Record<string, MeetingCardView[]>; answers: MeetingCardView[]; offers: Record<string, { question: string; steps: string[] }>; done: MeetingDoneView[] };

const BOOKING_TABS = ["overview", "appointments", "payments", "notes", "field", "activity"] as const;

/** Baseboard Bookings opened from a card: ?booking=<id>&date=<YYYY-MM-DD>&tab=<drawer tab>. */
export function bookingLinkFrom(search: string): { key: string; tab: string; date: string | null } | null {
  const params = new URLSearchParams(search);
  const id = params.get("booking") ?? "";
  if (!/^\d{1,12}$/.test(id) || Number(id) <= 0) return null;
  const date = params.get("date") ?? "";
  const tab = params.get("tab") ?? "";
  return { key: `booking:${Number(id)}`, tab: (BOOKING_TABS as readonly string[]).includes(tab) ? tab : "overview", date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null };
}

export function bookingHref(cleaning: CleaningCardItem | null | undefined, tab: typeof BOOKING_TABS[number] = "overview"): string | null {
  if (!cleaning?.bookingId) return null;
  return `/admin/bookings-board?booking=${cleaning.bookingId}${/^\d{4}-\d{2}-\d{2}$/.test(cleaning.date) ? `&date=${cleaning.date}` : ""}&tab=${tab}`;
}
export const customerHref = (phone: string | null | undefined) => phone ? `/admin/customers?phone=${encodeURIComponent(phone)}` : null;
export const textsHref = (phone: string | null | undefined) => phone ? `/admin/customers?phone=${encodeURIComponent(phone)}&tab=messages` : null;

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "·";
}

export function money(cents: number | null | undefined): string | null {
  if (!cents || cents <= 0) return null;
  return `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
}

/** "Tue, Dec 22 · 9:00 AM" (today and tomorrow say so). */
export function whenLine(cleaning: CleaningCardItem, now: number): string {
  return [/^\d{4}-\d{2}-\d{2}$/.test(cleaning.date) ? visitDay(cleaning.date, now) : cleaning.date, visitClock(cleaning.serviceDateTime)].filter(Boolean).join(" · ");
}

/** The small line under a name in a group card. */
export function itemLine(item: CardItemView, now: number): string {
  if (item.kind === "cleaning") return [whenLine(item, now), item.service, money(item.priceCents), item.team ? null : "No team"].filter(Boolean).join(" · ");
  if (item.kind === "customer") return item.next ? `Next: ${whenLine(item.next, now)}` : "No upcoming cleaning";
  return [item.source, item.since ? `waiting ${waited(item.since, now)}` : null, item.status].filter(Boolean).join(" · ");
}

export function itemName(item: CardItemView): string {
  return item.kind === "cleaning" ? item.customerName : item.name;
}

/** "2 days", "3 hours", "20 min". */
export function waited(since: string, now: number): string {
  const ms = now - Date.parse(since);
  if (!Number.isFinite(ms) || ms < 0) return "a moment";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${Math.max(1, minutes)} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"}`;
  return `${Math.floor(hours / 24)} days`;
}

export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  return minutes < 1 ? "now" : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
}

/** The tag on a card: its words and its tone (site colors: red, amber or green). */
export function tagView(tag: string | null): { label: string; tone: "bad" | "att" | "now" } | null {
  switch (tag) {
    case "complaint": return { label: "Complaint", tone: "bad" };
    case "payment": return { label: "Payment", tone: "att" };
    case "no_team": return { label: "No team", tone: "att" };
    case "waiting": return { label: "Waiting", tone: "att" };
    case "lead": return { label: "Lead", tone: "now" };
    default: return null;
  }
}

/**
 * The Live tab, newest on top: the cards of the update playing now (or that played last) and every answer's cards. `seen`
 * remembers when this screen first showed each card; the update's cards count as new each time that person's turn starts.
 */
export function liveCards(feed: MeetingFeedView | null | undefined, speaker: { key: string; turn: number } | null, seen: Map<string, number>, now: number): Array<{ card: MeetingCardView; seenAt: number; current: boolean }> {
  if (!feed) return [];
  const list: Array<{ card: MeetingCardView; seenAt: number; current: boolean }> = [];
  const mark = (id: string) => { if (!seen.has(id)) seen.set(id, now); return seen.get(id)!; };
  for (const card of speaker ? feed.updates[speaker.key] ?? [] : []) list.push({ card, seenAt: mark(`${card.id}#${speaker!.turn}`), current: true });
  for (const card of feed.answers) list.push({ card, seenAt: mark(card.id), current: false });
  return list.sort((a, b) => b.seenAt - a.seenAt || Number(b.current) - Number(a.current));
}

/** The words a "Yes, do it" button says in the meeting (the same as saying yes out loud). */
export const yesText = (name: string) => `${name}, yes, go ahead.`;

// ── Cards that come in when that person speaks (owner, 2026-12-20: "would be more powerful if they surfaced when that
// particular person starts to speak ... and have something like 'want to address the issue that Maya raised or chat
// with Maya and see if she can handle it'"; the story card look the owner picked) ──────────────────────────────────────

/** The teammates heard so far, in order: the one speaking now goes last. */
export function heardNext(heard: readonly string[], key: string): string[] {
  return heard[heard.length - 1] === key ? [...heard] : [...heard.filter((each) => each !== key), key];
}

/** A teammate's fix waiting for an OK shows while they speak, or once they have answered something in the meeting. */
export function offerShowing(feed: MeetingFeedView | null | undefined, key: string, speakerKey: string | null): boolean {
  return key === speakerKey || Boolean(feed?.answers.some((card) => card.teammateKey === key));
}

/**
 * The people who spoke before the one speaking now, most recent first, with what they brought up (their update's cards and
 * a fix waiting for an OK that isn't showing): folded into a small chip so the panel follows the conversation.
 */
export function earlierSpeakers(feed: MeetingFeedView | null | undefined, heard: readonly string[], speakerKey: string | null): Array<{ key: string; cards: MeetingCardView[]; offer: boolean; count: number }> {
  if (!feed) return [];
  return [...heard].reverse().filter((key) => key !== speakerKey).map((key) => {
    const cards = feed.updates[key] ?? [];
    const offer = Boolean(feed.offers[key]) && !offerShowing(feed, key, speakerKey);
    return { key, cards, offer, count: cards.length + (offer ? 1 : 0) };
  }).filter((group) => group.count > 0);
}

/** The big line at the top of a story card: the customer's own words when we have them, otherwise what the teammate said. */
export function storyLine(card: MeetingCardView): { text: string; customerWords: boolean } {
  const single = card.items.length === 1 ? card.items[0] : null;
  if (single?.kind === "lead" && single.last?.fromCustomer && single.last.text.trim()) return { text: single.last.text.trim(), customerWords: true };
  const said = card.why || card.title || single?.note || "";
  if (said.trim()) return { text: said.trim(), customerWords: false };
  if (single) return { text: itemName(single), customerWords: false };
  return { text: `${card.items.length} ${card.items.every((item) => item.kind === "lead") ? "leads" : "records"}`, customerWords: false };
}

/** What "<Name>, handle it" says in the meeting: the teammate is asked to take it on, and decides how. */
export function handleText(name: string, card: MeetingCardView): string {
  const who = card.items.length === 1 ? itemName(card.items[0]) : card.items.slice(0, 3).map(itemName).join(", ");
  const about = (card.why || card.title || "").trim();
  return `${name}, please handle this yourself: ${who}${about ? ` (${about.replace(/[.\s]+$/, "")})` : ""}.`;
}
