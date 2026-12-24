/**
 * "Leads right now" (owner-approved 2026-12-24): today's leads (New York time) by source and by stage, for the Command chat
 * card Maya shows when asked "where are our leads?". READS ONLY: nothing is saved, changed, sent or called.
 *
 * Owner rules:
 * - Sources: Thumbtack, Website, Phone call, Google, and Bark (always 0 and no faces until the owner says otherwise).
 *   Follow-ups and Past customers are shown at 0 until the owner decides how to fill them (2026-12-24).
 *   Yelp, email and texted-in leads are left out.
 * - Thumbtack counts only leads we bought (owner, 2026-12-24): the line is connected, by the rule in ./thumbtackBought
 *   (no "accept the lead on Thumbtack" notice came back within 1 minute of our latest text, or the customer wrote after
 *   it). Lead price, status and refund link are on every Thumbtack lead, bought or not, so they are not used.
 * - Latest activity: the 10 most recent things that happened to today's leads (new lead, latest text either way, price
 *   sent, booked, lost or opted out, on a call now), worked out from the same records.
 * - Stages: New → Talking → Quoted → Booked, or Lost.
 * - Talking means the customer answered at least once. Thumbtack's automatic "accept the lead on Thumbtack" notice is not
 *   the customer (isThumbtackRelayNotice). A lead that phoned us in has talked to us.
 * - Green "texting" ring: the customer has answered, there was a text either way in the last 15 minutes, and the lead
 *   is not booked or lost. Orange "call" ring: Madison is on a call with the lead now (./liveCalls).
 */
import { sql } from "drizzle-orm";
import { easternToMs } from "./leadFollowUpRules";
import { leadPhoneKey, NEW_LEAD_SOURCES } from "./leadCallStore";
import { firstLinkMessage } from "./leadReview";
import { isThumbtackRelayNotice, threadMessages } from "./conversationThread";
import type { ConversationMessage } from "./leadFollowUpTexts";
import { thumbtackBoughtStatus } from "./thumbtackBought";

interface Executor { execute(query: any): Promise<any> }

export const PIPELINE_SOURCES = ["thumbtack", "website", "phone", "google", "bark", "followups", "past"] as const;
export type PipelineSource = typeof PIPELINE_SOURCES[number];
export const PIPELINE_SOURCE_LABEL: Record<PipelineSource, string> = {
  thumbtack: "Thumbtack", website: "Website", phone: "Phone call", google: "Google", bark: "Bark", followups: "Follow-ups", past: "Past customers",
};
export const PIPELINE_STAGES = ["new", "talking", "quoted", "booked", "lost"] as const;
export type PipelineStage = typeof PIPELINE_STAGES[number];
export const PIPELINE_STAGE_LABEL: Record<PipelineStage, string> = { new: "New", talking: "Talking", quoted: "Quoted", booked: "Booked", lost: "Lost" };
export type PipelineRing = "call" | "texting" | null;

export type PipelineLead = {
  key: string; sessionId: number; name: string; phone: string | null; source: PipelineSource; stage: PipelineStage; ring: PipelineRing;
  receivedAtMs: number; lastTextAtMs: number | null; serviceType: string | null; bedrooms: string | null; bathrooms: string | null; address: string | null;
  /** First-cleaning total of the booking made today, when the lead booked through LeadFlow (null when unknown). */
  bookedCents: number | null;
  /** What the lead cost us (a bought Thumbtack lead's price, in cents); null when we paid nothing or don't know. */
  costCents?: number | null;
};
export type PipelineActivityKind = "new" | "texted" | "replied" | "quoted" | "booked" | "lost" | "optout" | "call";
export type PipelineActivity = { leadKey: string; kind: PipelineActivityKind; atMs: number };
/** How many activity lines the card shows. */
export const ACTIVITY_LIMIT = 10;
export type LeadPipeline = {
  date: string; generatedAtMs: number;
  /** Dollars booked today across the leads shown (first-cleaning totals, in cents). */
  bookedCents: number;
  /** What today's leads cost (Thumbtack lead prices of the leads shown, in cents). Cost per lead = costCents / leads. */
  costCents: number;
  sources: Array<{ source: PipelineSource; label: string; count: number }>;
  stages: Array<{ stage: PipelineStage; label: string; count: number }>;
  leads: PipelineLead[];
  /** Newest first, at most ACTIVITY_LIMIT. */
  activity: PipelineActivity[];
};

const MINUTE = 60_000, DAY = 86_400_000;
/** A text this recent (either way) means the conversation is going on now. */
export const TEXTING_NOW_MS = 15 * MINUTE;
/** Messages up to this long before the lead arrived still belong to it (clock differences between systems). */
const BEFORE_LEAD_MS = 10 * MINUTE;
const INTERNAL_NUMBERS = new Set(["2028519290"]);
const LOST_STAGES = new Set(["LOST", "NOT_INTERESTED"]);
const QUOTE_STAGES = new Set(["QUOTE_SENT", "FLOWC_QUOTE_SENT"]);
const PRICE_PATTERN = /\$\s?\d{2,4}/;
const WEBSITE = new Set(["form", "widget", "widget-popup", "webform", "quoteform"]);
const PHONE = new Set(["voice", "ai_call"]);

// ─── Pure rules (tested on their own) ─────────────────────────────────────────

const lower = (value: unknown) => typeof value === "string" ? value.trim().toLowerCase() : "";

/** Which card source a lead conversation belongs to, or null when the card leaves it out. */
export function pipelineSource(row: { leadSource: unknown; utmSource?: unknown; gclid?: unknown }): PipelineSource | null {
  const lead = lower(row.leadSource), utm = lower(row.utmSource);
  if (lead.startsWith("thumbtack")) return "thumbtack"; // counted only once bought (thumbtackBoughtStatus)
  if (lead === "bark" || lead === "bark-sms") return "bark";
  if (!WEBSITE.has(lead) && !PHONE.has(lead)) return null; // Yelp, email, texted in
  if (utm === "google" || (typeof row.gclid === "string" && row.gclid.trim())) return "google";
  return WEBSITE.has(lead) ? "website" : "phone";
}

/** The customer's own texts (Thumbtack's automatic notice and empty records left out). */
export function customerTexts(messages: ConversationMessage[]): ConversationMessage[] {
  return messages.filter((m) => m.from === "customer" && m.text.trim() !== "" && !isThumbtackRelayNotice(m.text));
}

export function pipelineStage(facts: {
  booked: boolean; lost: boolean; quoteStage: boolean; linkSent: boolean; messages: ConversationMessage[]; phonedIn: boolean;
}): PipelineStage {
  if (facts.booked) return "booked";
  if (facts.lost) return "lost";
  const priceSent = facts.messages.some((m) => m.from === "us" && PRICE_PATTERN.test(m.text));
  if (facts.quoteStage || facts.linkSent || priceSent || firstLinkMessage(facts.messages)) return "quoted";
  if (facts.phonedIn || customerTexts(facts.messages).length > 0) return "talking";
  return "new";
}

export function pipelineRing(input: { stage: PipelineStage; onCall: boolean; messages: ConversationMessage[]; nowMs: number }): { ring: PipelineRing; lastTextAtMs: number | null } {
  const real = input.messages.filter((m) => !(m.from === "customer" && isThumbtackRelayNotice(m.text)));
  const lastTextAtMs = real.length ? Math.max(...real.map((m) => m.atMs)) : null;
  if (input.onCall) return { ring: "call", lastTextAtMs };
  const open = input.stage !== "booked" && input.stage !== "lost";
  const answered = customerTexts(input.messages).length > 0;
  return { ring: open && answered && lastTextAtMs !== null && input.nowMs - lastTextAtMs <= TEXTING_NOW_MS ? "texting" : null, lastTextAtMs };
}

/** What happened to one lead today, for the activity list. */
export function leadActivity(input: {
  key: string; stage: PipelineStage; ring: PipelineRing; optedOut: boolean; receivedAtMs: number; bookedAtMs: number | null;
  messages: ConversationMessage[]; nowMs: number;
}): PipelineActivity[] {
  const { key } = input;
  const events: PipelineActivity[] = [{ leadKey: key, kind: "new", atMs: input.receivedAtMs }];
  const real = input.messages.filter((m) => m.text.trim() !== "" && !isThumbtackRelayNotice(m.text)).sort((a, b) => a.atMs - b.atMs);
  const link = firstLinkMessage(real);
  const priceAt = [real.find((m) => m.from === "us" && PRICE_PATTERN.test(m.text))?.atMs, link?.atMs].filter((v): v is number => typeof v === "number");
  const quotedAt = priceAt.length ? Math.min(...priceAt) : null;
  if (quotedAt !== null && input.stage !== "new" && input.stage !== "talking") events.push({ leadKey: key, kind: "quoted", atMs: quotedAt });
  const last = real[real.length - 1];
  if (last && last.atMs !== quotedAt) events.push({ leadKey: key, kind: last.from === "us" ? "texted" : "replied", atMs: last.atMs });
  if (input.stage === "booked") events.push({ leadKey: key, kind: "booked", atMs: input.bookedAtMs ?? last?.atMs ?? input.receivedAtMs });
  if (input.stage === "lost") events.push({ leadKey: key, kind: input.optedOut ? "optout" : "lost", atMs: last?.atMs ?? input.receivedAtMs });
  if (input.ring === "call") events.push({ leadKey: key, kind: "call", atMs: input.nowMs });
  return events;
}

export function summarize(leads: PipelineLead[], date: string, nowMs: number, activity: PipelineActivity[] = []): LeadPipeline {
  const shown = leads.filter((lead) => lead.source !== "bark"); // Bark stays 0 until the owner says otherwise
  const shownKeys = new Set(shown.map((lead) => lead.key));
  return {
    date, generatedAtMs: nowMs,
    bookedCents: shown.reduce((sum, lead) => sum + (lead.stage === "booked" && lead.bookedCents ? lead.bookedCents : 0), 0),
    costCents: shown.reduce((sum, lead) => sum + (lead.costCents ?? 0), 0),
    sources: PIPELINE_SOURCES.map((source) => ({ source, label: PIPELINE_SOURCE_LABEL[source], count: shown.filter((lead) => lead.source === source).length })),
    stages: PIPELINE_STAGES.map((stage) => ({ stage, label: PIPELINE_STAGE_LABEL[stage], count: shown.filter((lead) => lead.stage === stage).length })),
    leads: shown.sort((a, b) => a.receivedAtMs - b.receivedAtMs),
    activity: activity.filter((item) => shownKeys.has(item.leadKey)).sort((a, b) => b.atMs - a.atMs).slice(0, ACTIVITY_LIMIT),
  };
}

// ─── Reading (read only) ──────────────────────────────────────────────────────

const rowsOf = (result: any): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : [];
const msOf = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
};
const text = (value: unknown, max = 255) => typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
const phoneVariants = (keys: string[]) => Array.from(new Set(keys.flatMap((key) => [`+1${key}`, key, `1${key}`])));
const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));

/** "$22.00" → 2200. Null when it is not a price. */
export function priceCents(value: unknown): number | null {
  const match = typeof value === "string" ? value.replace(/,/g, "").match(/\d+(?:\.\d+)?/) : null;
  const cents = match ? Math.round(Number(match[0]) * 100) : NaN;
  return Number.isFinite(cents) && cents >= 0 ? cents : null;
}

/** Thumbtack lead prices by phone (last 10 digits), from Thumbtack's new-lead events since `sinceMs`. Each lead once. Read only. */
export async function thumbtackLeadCosts(db: Executor, sinceMs: number): Promise<Map<string, number>> {
  const rows = rowsOf(await db.execute(sql`SELECT raw_payload, created_at FROM webhook_events
    WHERE source = ${"thumbtack"} AND event_type = ${"NegotiationCreatedV4"} ORDER BY id DESC LIMIT 200`));
  const costs = new Map<string, number>(), seen = new Set<string>();
  for (const row of rows) {
    const at = msOf(row.created_at);
    if (at === null || at < sinceMs) continue;
    let data: any;
    try { data = JSON.parse(String(row.raw_payload))?.data; } catch { continue; }
    const id = text(data?.negotiationID), phone = leadPhoneKey(data?.customer?.phone), cents = priceCents(data?.leadPrice);
    if (!id || !phone || cents === null || seen.has(id)) continue;
    seen.add(id);
    costs.set(phone, (costs.get(phone) ?? 0) + cents);
  }
  return costs;
}

/** Today's start and end in New York time. */
export function todayRange(nowMs: number): { date: string; start: number; end: number } {
  const date = easternDate(nowMs);
  const [year, month, day] = date.split("-").map(Number);
  const next = easternDate(easternToMs(year, month, day) + 36 * 3_600_000).split("-").map(Number);
  return { date, start: easternToMs(year, month, day), end: easternToMs(next[0], next[1], next[2]) };
}

/** Today's lead pipeline. `liveCalls` is the set of phones (last 10 digits) Madison is on a call with now. */
export async function readLeadPipelineToday(db: Executor, nowMs: number, liveCalls: Set<string>): Promise<LeadPipeline> {
  const { date, start, end } = todayRange(nowMs);
  const sessions = rowsOf(await db.execute(sql`SELECT id, leadPhone, leadName, leadSource, utmSource, gclid, stage, isBooked, smsOptOut, lostReason,
      serviceType, bedrooms, bathrooms, address, barkQA, createdAt, messageHistory
    FROM conversation_sessions WHERE createdAt >= ${new Date(start)} AND createdAt < ${new Date(end)}
      AND leadSource IN (${sql.join(NEW_LEAD_SOURCES.map((s) => sql`${s}`), sql`, `)})
    ORDER BY createdAt ASC LIMIT 400`));

  // One lead per phone (a conversation without a phone is its own lead); its source is its first conversation that has one.
  type Group = { key: string; phoneKey: string | null; rows: any[]; source: PipelineSource | null };
  const groups = new Map<string, Group>();
  for (const row of sessions) {
    const phoneKey = leadPhoneKey(row.leadPhone);
    if (phoneKey && INTERNAL_NUMBERS.has(phoneKey)) continue;
    const source = pipelineSource(row);
    const key = phoneKey ?? `session:${row.id}`;
    const group = groups.get(key) ?? { key, phoneKey, rows: [], source: null };
    group.rows.push(row);
    if (!group.source && source) group.source = source;
    groups.set(key, group);
  }
  const counted = Array.from(groups.values()).filter((group) => group.source !== null);
  if (!counted.length) return summarize([], date, nowMs);

  // Every conversation of these phones touched since yesterday (the inbox copy holds texts too), and today's bookings.
  const phoneKeys = counted.map((group) => group.phoneKey).filter((key): key is string => key !== null);
  const variants = phoneVariants(phoneKeys).map((p) => sql`${p}`);
  const related = phoneKeys.length ? rowsOf(await db.execute(sql`SELECT leadPhone, smsOptOut, messageHistory FROM conversation_sessions
    WHERE leadPhone IN (${sql.join(variants, sql`, `)}) AND updatedAt >= ${new Date(start - DAY)} ORDER BY updatedAt DESC LIMIT 1000`)) : [];
  const bookedPhones = new Set<string>(), linkPhones = new Set<string>(), bookedCentsByPhone = new Map<string, number>(), bookedAtByPhone = new Map<string, number>();
  if (phoneKeys.length) {
    for (const row of rowsOf(await db.execute(sql`SELECT customerPhone, firstCleaningTotalCents, createdAt FROM bookings WHERE customerPhone IN (${sql.join(variants, sql`, `)})
        AND createdAt >= ${new Date(start - BEFORE_LEAD_MS)} AND status NOT IN ('cancelled', 'canceled')`))) {
      const key = leadPhoneKey(row.customerPhone);
      if (!key) continue;
      bookedPhones.add(key);
      const bookedAt = msOf(row.createdAt);
      if (bookedAt !== null) bookedAtByPhone.set(key, Math.min(bookedAt, bookedAtByPhone.get(key) ?? Infinity));
      const cents = Number(row.firstCleaningTotalCents);
      if (Number.isFinite(cents) && cents > 0) bookedCentsByPhone.set(key, (bookedCentsByPhone.get(key) ?? 0) + Math.round(cents));
    }
    for (const row of rowsOf(await db.execute(sql`SELECT customerPhone, stage FROM booking_funnel_records WHERE customerPhone IN (${sql.join(variants, sql`, `)})
        AND createdAt >= ${new Date(start - BEFORE_LEAD_MS)}`))) {
      const key = leadPhoneKey(row.customerPhone);
      if (!key) continue;
      linkPhones.add(key);
      if (row.stage === "booked") bookedPhones.add(key);
    }
  }

  // What the bought Thumbtack leads cost (owner, 2026-12-24: lead cost for the day, and blended cost per lead).
  const costs = counted.some((group) => group.source === "thumbtack" && group.phoneKey) ? await thumbtackLeadCosts(db, start - BEFORE_LEAD_MS) : new Map<string, number>();

  const activity: PipelineActivity[] = [];
  const leads: PipelineLead[] = counted.flatMap((group): PipelineLead[] => {
    const first = group.rows[0], newest = group.rows[group.rows.length - 1];
    const receivedAtMs = msOf(first.createdAt) ?? nowMs;
    const histories = group.phoneKey ? related.filter((row) => leadPhoneKey(row.leadPhone) === group.phoneKey).map((row) => row.messageHistory) : [];
    const messages = threadMessages([...group.rows.map((row) => row.messageHistory), ...histories])
      .filter((m) => m.atMs >= receivedAtMs - BEFORE_LEAD_MS).map(({ from, atMs, text: words }) => ({ from, atMs, text: words }));
    if (group.source === "thumbtack" && thumbtackBoughtStatus(messages, nowMs, group.rows.find((row) => lower(row.leadSource).startsWith("thumbtack"))?.leadSource) !== "bought") return []; // not bought (or still checking)
    const optedOut = group.rows.some((row) => Number(row.smsOptOut) === 1)
      || (group.phoneKey !== null && related.some((row) => leadPhoneKey(row.leadPhone) === group.phoneKey && Number(row.smsOptOut) === 1));
    const stage = pipelineStage({
      booked: group.rows.some((row) => Number(row.isBooked) === 1) || (group.phoneKey !== null && bookedPhones.has(group.phoneKey)),
      lost: optedOut || group.rows.some((row) => LOST_STAGES.has(String(row.stage)) || text(row.lostReason)),
      quoteStage: group.rows.some((row) => QUOTE_STAGES.has(String(row.stage))),
      linkSent: group.phoneKey !== null && linkPhones.has(group.phoneKey),
      messages,
      phonedIn: group.rows.some((row) => PHONE.has(lower(row.leadSource))),
    });
    const { ring, lastTextAtMs } = pipelineRing({ stage, onCall: group.phoneKey !== null && liveCalls.has(group.phoneKey), messages, nowMs });
    activity.push(...leadActivity({ key: group.key, stage, ring, optedOut, receivedAtMs, messages, nowMs,
      bookedAtMs: group.phoneKey !== null ? bookedAtByPhone.get(group.phoneKey) ?? null : null }));
    const pick = (field: string) => text(group.rows.map((row) => row[field]).reverse().find((value) => text(value)), 255);
    return [{
      key: group.key, sessionId: Number(newest.id), name: pick("leadName") ?? "New lead", phone: group.phoneKey ? text(newest.leadPhone, 40) : null,
      source: group.source!, stage, ring, receivedAtMs, lastTextAtMs,
      serviceType: pick("serviceType"), bedrooms: pick("bedrooms"), bathrooms: pick("bathrooms"), address: pick("address"),
      bookedCents: stage === "booked" && group.phoneKey !== null ? bookedCentsByPhone.get(group.phoneKey) ?? null : null,
      costCents: group.source === "thumbtack" && group.phoneKey !== null ? costs.get(group.phoneKey) ?? null : null,
    }];
  });
  return summarize(leads, date, nowMs, activity);
}

/** What Maya reads (first names only, no phone numbers): the card itself shows the details. */
export function pipelineForMaya(pipeline: LeadPipeline) {
  const firstName = (name: string) => name.trim().split(/\s+/)[0] || "(no name)";
  return {
    date: pipeline.date,
    total: pipeline.leads.length,
    bookedToday: `$${Math.round(pipeline.bookedCents / 100).toLocaleString("en-US")}`,
    leadCostToday: `$${Math.round(pipeline.costCents / 100).toLocaleString("en-US")}`,
    costPerLead: pipeline.leads.length ? `$${Math.round(pipeline.costCents / pipeline.leads.length / 100).toLocaleString("en-US")}` : null,
    bySource: Object.fromEntries(pipeline.sources.map((s) => [s.label, s.count])),
    byStage: Object.fromEntries(pipeline.stages.map((s) => [s.label, s.count])),
    onACallNow: pipeline.leads.filter((lead) => lead.ring === "call").map((lead) => firstName(lead.name)),
    textingNow: pipeline.leads.filter((lead) => lead.ring === "texting").map((lead) => firstName(lead.name)),
    leads: pipeline.leads.slice(0, 40).map((lead) => ({ name: firstName(lead.name), source: PIPELINE_SOURCE_LABEL[lead.source], stage: PIPELINE_STAGE_LABEL[lead.stage] })),
    note: "Today's leads (New York time). Thumbtack counts only leads we bought and connected with; Bark, Follow-ups and Past customers show 0 for now. Read-only.",
  };
}
