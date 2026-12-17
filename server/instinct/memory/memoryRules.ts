/**
 * Instinct Memory — the rules every stored item must pass (owner-approved Step 2, 2026-12-17). Pure functions, no
 * database and no AI: the reader asks the AI for proposals, and only proposals that pass these checks are stored.
 *
 * The most important rule: NO QUOTE, NO ITEM. The quote must appear word for word in the message it cites (after
 * harmless normalisation: case, spacing, curly quotes). An invented or paraphrased quote is thrown away.
 */
import { createHash } from "crypto";

/**
 * The four categories (owner-approved adjustment, 2026-12-17):
 * commitment = Commitments & Obligations (a promise or something owed, by us or by them);
 * preference = Preferences & Restrictions; decision = Decisions & Changes; fact = Customer & Property Facts.
 * Scope (where it applies) and timing (standing / temporary / one appointment) are kept separately from the category.
 */
export const MEMORY_TYPES = ["commitment", "preference", "decision", "fact"] as const;
export type MemoryType = typeof MEMORY_TYPES[number];
/** Items stored before the four categories keep their old type in the database; this is the category each belongs to. */
export const LEGACY_TYPE_GROUP: Record<string, MemoryType> = {
  commitment: "commitment", obligation: "commitment", preference: "preference", restriction: "preference",
  decision: "decision", exception: "decision", fact: "fact", access: "fact", identity: "fact",
};
export const memoryGroup = (type: string): MemoryType | null => LEGACY_TYPE_GROUP[type] ?? null;
/** Promises and things owed: never expire or close by themselves (only evidence or staff close them). */
export const isPromiseType = (type: string) => memoryGroup(type) === "commitment";
export const OWED_BY = ["us", "them"] as const;
export type OwedBy = typeof OWED_BY[number];
export const MEMORY_SCOPES = ["customer", "address", "booking", "visit", "conversation"] as const;
export type MemoryScope = typeof MEMORY_SCOPES[number];
export const MEMORY_STATUSES = ["active", "fulfilled", "expired", "superseded", "disputed"] as const;
export type MemoryStatus = typeof MEMORY_STATUSES[number];
export const SAID_BY = ["customer", "cleaner", "staff", "instinct", "auto_text", "phone_ai", "other_ai", "unknown"] as const;
export type SaidBy = typeof SAID_BY[number];
export const SUBJECT_KINDS = ["customer", "cleaner"] as const;
export type SubjectKind = typeof SUBJECT_KINDS[number];
export const SOURCE_KINDS = ["sms", "call", "note", "booking_change"] as const;
export type SourceKind = typeof SOURCE_KINDS[number];
/** Who the item's authority comes from (informational; staff and company rules outrank AI guesses). */
export type Authority = "customer" | "cleaner" | "staff" | "system" | "ai";

/** Bumped whenever the instructions or rules change, so every stored item says which version made it. */
export const EXTRACTOR_VERSION = "memory-v2";
export const DAY_MS = 24 * 60 * 60 * 1000;
/** A quote shorter than this proves nothing ("ok", "yes"). */
export const MIN_QUOTE_CHARS = 4;
export const MAX_QUOTE_CHARS = 1000;
export const MAX_STATEMENT_CHARS = 500;
/** Proposals the AI itself is unsure about are not stored. */
export const MIN_CONFIDENCE = 0.5;

/** One message, call transcript, note or booking change the reader shows the AI. */
export interface SourceItem {
  /** Stable reference stored with the item (never message text), e.g. "sms:ref-1a2b3c4d5e" or "call:voice:12". */
  ref: string;
  atMs: number;
  who: SaidBy;
  whoName: string | null;
  channel: SourceKind;
  text: string;
}

export interface Subject { kind: SubjectKind; key: string; name: string | null }

/** What the AI proposes for one new item. */
export interface ProposedRecord {
  itemId: string;
  type: string;
  scope: string;
  statement: string;
  quote: string;
  saidBy: string | null;
  visitDate: string | null;
  address: string | null;
  dueAt: string | null;
  validUntil: string | null;
  /** True for an instruction that applies for a limited period (with or without a stated end). */
  temporary?: boolean | null;
  /** Commitments only: who owes it. */
  owedBy?: string | null;
  aboutOther: string | null;
  initialStatus: string | null;
  /** When initialStatus is not "active": the new or later message that shows it, and an exact quote from it. */
  statusItemId?: string | null;
  statusQuote?: string | null;
  replacesRecordId: number | null;
  confidence: number | null;
}
export interface ProposedUpdate { recordId: number; status: string; itemId: string; quote: string; reason: string }
export interface Proposals { records: ProposedRecord[]; updates: ProposedUpdate[] }

/** An active item as the reader knows it (what the AI may update). */
export interface ActiveRecord {
  id: number; memoryType: MemoryType; scopeKind: MemoryScope; statement: string; evidenceQuote: string;
  visitDate: string | null; dueAtMs: number | null; validUntilMs: number | null; status: MemoryStatus;
}

/** A checked item, ready to store. */
export interface NewRecord {
  recordKey: string;
  subjectKind: SubjectKind;
  subjectKey: string;
  scopeKind: MemoryScope;
  bookingId: number | null;
  visitDate: string | null;
  addressText: string | null;
  memoryType: MemoryType;
  statement: string;
  details: string | null;
  evidenceQuote: string;
  sourceKind: SourceKind;
  sourceRef: string;
  saidBy: SaidBy;
  saidByName: string | null;
  saidAtMs: number;
  authority: Authority;
  status: MemoryStatus;
  statusReason: string | null;
  statusEvidence: string | null;
  supersedesId: number | null;
  dueAtMs: number | null;
  validUntilMs: number | null;
  confidence: number | null;
  extractorVersion: string;
  /** The end date was set by the standard one-visit rule, not stated in the messages (not stored; for the quality check). */
  autoEnd?: boolean;
}
export interface CheckedUpdate { recordId: number; status: Exclude<MemoryStatus, "active">; reason: string; evidence: string; atMs: number }
export interface Rejection { what: "record" | "update"; itemId: string | null; reason: string }
/** Something the checks changed instead of refusing (for example a "done" with no evidence is kept open). */
export interface Adjustment { itemId: string | null; note: string }

/**
 * Sensitive personal information is never stored (owner-approved adjustment, 2026-12-17). The AI is told to keep the
 * operational instruction and leave the reason out; this is the code safety net: a statement or quote containing one of
 * these words is refused. Allergies or sensitivities to products are NOT on the list (they are operational).
 */
const SENSITIVE_PATTERNS: Array<[string, RegExp]> = [
  ["health", /\b(cancer|chemo\w*|tumou?r|surger(y|ies)|operation on|hospital\w*|hospice|diagnos\w*|illness|sick|covid|flu|stroke|heart attack|dementia|alzheimer'?s?|diabet\w*|disabilit\w*|medication|meds|injur(y|ies|ed)|broke (my|his|her) (leg|arm|hip|wrist|ankle)|recovering|physical therapy|doctor'?s orders|terminal)\b/],
  ["pregnancy", /\b(pregnan\w*|miscarr\w*|expecting a baby|due date for the baby|maternity|ivf)\b/],
  ["death", /\b(passed away|died|dying|death|funeral|bereave\w*|memorial service|wake for|lost (my|his|her|our) (mom|mother|dad|father|husband|wife|son|daughter|brother|sister|grandma|grandmother|grandpa|grandfather))\b/],
  ["mental health", /\b(depress\w*|mental health|therap(y|ist)|psychiatr\w*|rehab|panic attacks?|suicid\w*|breakdown)\b/],
  ["money trouble", /\b(bankrupt\w*|unemploy\w*|laid off|lost (my|his|her) job|can'?t afford|money is tight|tight on money|financial (hardship|trouble|difficult\w*)|behind on (rent|bills))\b/],
  ["family/legal", /\b(divorc\w*|separat(ed|ing) from|custody|restraining order|arrest\w*|jail|prison|probation|lawsuit|immigration|deport\w*|visa status)\b/],
  ["religion", /\b(religio\w*|church service|mosque|synagogue|ramadan|shabbat|sabbath)\b/],
];
/** The kind of sensitive information found in the text, or null. */
export function sensitiveKind(text: string): string | null {
  const value = normalizeForQuote(text);
  for (const [kind, pattern] of SENSITIVE_PATTERNS) if (pattern.test(value)) return kind;
  return null;
}

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);

/** Case, spacing, curly quotes and dashes don't count as differences. */
export function normalizeForQuote(value: string): string {
  return value.normalize("NFKC").toLowerCase()
    .replace(/[\u2018\u2019\u201A\u201B\u2032`´]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\s+/g, " ")
    .trim();
}
/** The quote without wrapping quotation marks or a trailing full stop the AI may add. */
export function trimQuote(value: string): string {
  return value.trim().replace(/^["'\u201C\u2018«]+/, "").replace(/["'\u201D\u2019»]+$/, "").replace(/[.\s]+$/, "").trim();
}
/** True when the quote appears word for word in the source text. */
export function quoteAppearsIn(quote: string, sourceText: string): boolean {
  const q = normalizeForQuote(trimQuote(quote));
  if (q.length < MIN_QUOTE_CHARS || q.length > MAX_QUOTE_CHARS) return false;
  return normalizeForQuote(sourceText).includes(q);
}

/** E.164 for US numbers (10 digits, or 11 starting with 1); null for placeholders and anything else. */
export function subjectPhone(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

export function authorityOf(who: SaidBy): Authority {
  if (who === "customer") return "customer";
  if (who === "cleaner") return "cleaner";
  if (who === "staff") return "staff";
  if (who === "auto_text") return "system";
  return "ai";
}

export function recordKeyOf(subjectKey: string, sourceRef: string, type: string, statement: string): string {
  return createHash("sha256").update([subjectKey, sourceRef, type, normalizeForQuote(statement)].join("\u0000")).digest("hex");
}

/** "YYYY-MM-DD" that is a real calendar date. */
export function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
/** An ISO time (with offset) the AI gave, as ms; null when missing or unreadable. */
export function isoMs(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}
/** An end or due time the AI gave, as ms. A date with no time ("2027-02-18") means the END of that day in New York,
 *  not midnight UTC (which is 7 PM the evening before). */
export function endTimeMs(value: unknown): number | null {
  if (typeof value === "string" && validDate(value.trim())) return endOfEasternDayMs(value.trim());
  return isoMs(value);
}
/** End of a calendar day in New York (the business's time zone), as ms. */
export function endOfEasternDayMs(date: string): number {
  // 23:59:59 in New York is 04:59:59 (EST) or 03:59:59 (EDT) UTC the next day; take the later one to be safe.
  return Date.parse(`${date}T23:59:59-05:00`);
}

const clip = (value: string, max: number) => value.length > max ? value.slice(0, max - 1) + "…" : value;

/** What is kept in the record's details column (no schema change): who it is about, temporary, who owes it. */
export function detailsJson(input: { aboutOther: string | null; temporary: boolean; owedBy: OwedBy | null }): string | null {
  const value: Record<string, unknown> = {};
  if (input.aboutOther) value.aboutOther = input.aboutOther;
  if (input.temporary) value.temporary = true;
  if (input.owedBy) value.owedBy = input.owedBy;
  return Object.keys(value).length ? JSON.stringify(value) : null;
}
export function readDetails(raw: unknown): { aboutOther: string | null; temporary: boolean; owedBy: OwedBy | null } {
  try {
    const value = raw ? JSON.parse(String(raw)) : null;
    return {
      aboutOther: typeof value?.aboutOther === "string" ? value.aboutOther : null,
      temporary: value?.temporary === true,
      owedBy: oneOf(OWED_BY, value?.owedBy) ? value.owedBy : null,
    };
  } catch { return { aboutOther: null, temporary: false, owedBy: null }; }
}

/**
 * Checks the AI's proposals against the items it was shown. Returns what may be stored and why the rest was refused.
 * Only NEW items (not the context shown for understanding) can be the source of a new item or an update. LATER items
 * (after the new ones) may only serve as evidence that a new item is already done.
 */
export function checkProposals(input: {
  subject: Subject;
  proposals: Proposals;
  newItems: Record<string, SourceItem>;
  laterItems?: Record<string, SourceItem>;
  active: ActiveRecord[];
  nowMs: number;
}): { records: NewRecord[]; updates: CheckedUpdate[]; rejected: Rejection[]; adjusted: Adjustment[] } {
  const { subject, proposals, newItems, active, nowMs } = input;
  const laterItems = input.laterItems ?? {};
  const rejected: Rejection[] = [];
  const adjusted: Adjustment[] = [];
  const records: NewRecord[] = [];
  const activeIds = new Map(active.map(record => [record.id, record]));
  const replaced = new Set<number>();

  for (const p of Array.isArray(proposals?.records) ? proposals.records : []) {
    const itemId = typeof p?.itemId === "string" ? p.itemId : null;
    const refuse = (reason: string) => { rejected.push({ what: "record", itemId, reason }); };
    const item = itemId ? newItems[itemId] : undefined;
    if (!item) { refuse("cites a message that is not one of the new messages"); continue; }
    if (!oneOf(MEMORY_TYPES, p.type)) { refuse(`unknown type ${String(p.type)}`); continue; }
    const type: MemoryType = p.type;
    const promise = type === "commitment";
    if (!oneOf(MEMORY_SCOPES, p.scope)) { refuse(`unknown scope ${String(p.scope)}`); continue; }
    const statement = typeof p.statement === "string" ? p.statement.replace(/\s+/g, " ").trim() : "";
    if (statement.length < 3) { refuse("empty statement"); continue; }
    const quote = typeof p.quote === "string" ? trimQuote(p.quote) : "";
    if (!quoteAppearsIn(quote, item.text)) { refuse("quote not found word for word in the cited message"); continue; }
    const sensitive = sensitiveKind(`${statement} \n ${quote}`);
    if (sensitive) { refuse(`sensitive personal information (${sensitive})`); continue; }
    const confidence = typeof p.confidence === "number" && Number.isFinite(p.confidence) ? Math.max(0, Math.min(1, p.confidence)) : null;
    if (confidence !== null && confidence < MIN_CONFIDENCE) { refuse("AI not confident enough"); continue; }
    const visitDate = validDate(p.visitDate) ? p.visitDate : null;
    if (p.scope === "visit" && !visitDate) { refuse("one-visit item without a valid date"); continue; }
    // About one property but the messages don't say which: kept as "property not identified" (address scope with no
    // address), never widened to the whole customer, so it cannot be applied to another property.
    const addressText = p.scope === "address" && typeof p.address === "string" && p.address.trim() ? clip(p.address.trim(), 255) : null;

    // Promises: a deadline only when the AI says one was stated or clearly implied (code never invents one), and no end
    // date, so a promise never expires or closes by itself. A missed deadline makes it overdue, not done.
    const dueAtMs = promise ? endTimeMs(p.dueAt) : null;
    let validUntilMs = promise ? null : endTimeMs(p.validUntil);
    // A one-visit item lasts at least through its visit: with no end, or an end before the visit day is over, it gets
    // the standard end (end of the day after the visit), so it can never disappear before the cleaning.
    let autoEnd = false;
    if (!promise && p.scope === "visit" && visitDate) {
      const visitEnd = endOfEasternDayMs(visitDate);
      if (validUntilMs !== null && validUntilMs < visitEnd) adjusted.push({ itemId, note: "end date was before the visit; set to the day after the visit" });
      if (validUntilMs === null || validUntilMs < visitEnd) { validUntilMs = visitEnd + DAY_MS; autoEnd = true; }
    }
    const temporary = !promise && p.scope !== "visit" && p.temporary === true;
    const owedBy: OwedBy | null = promise ? (oneOf(OWED_BY, p.owedBy) ? p.owedBy : null) : null;
    // The message author is known for texts; for calls, notes and changes the AI says who said it.
    const saidBy: SaidBy = item.channel === "sms" ? item.who : (oneOf(SAID_BY, p.saidBy) ? p.saidBy : item.who);

    // Already done or passed when read: only with an exact quote from a new or later message that shows it. Without
    // that evidence the item is kept open (never closed on the AI's word alone).
    let status: MemoryStatus = "active";
    let statusEvidence: string | null = null;
    if (p.initialStatus === "fulfilled" || p.initialStatus === "expired") {
      const evidenceId = typeof p.statusItemId === "string" ? p.statusItemId : null;
      const evidenceItem = evidenceId ? (newItems[evidenceId] ?? laterItems[evidenceId]) : undefined;
      const evidenceQuote = typeof p.statusQuote === "string" ? trimQuote(p.statusQuote) : "";
      if (evidenceItem && quoteAppearsIn(evidenceQuote, evidenceItem.text)) {
        status = p.initialStatus;
        statusEvidence = clip(`${evidenceQuote} [${evidenceItem.ref}]`, 1000);
      } else {
        adjusted.push({ itemId, note: `kept open: "${p.initialStatus}" without a quote from a new or later message that shows it` });
      }
    }
    if (status === "active" && !promise && validUntilMs !== null && validUntilMs < nowMs) {
      status = "expired";
      statusEvidence = "end date passed before it was read";
    }

    let supersedesId: number | null = null;
    if (typeof p.replacesRecordId === "number") {
      if (!activeIds.has(p.replacesRecordId)) { refuse("replaces an item that is not active for this person"); continue; }
      supersedesId = p.replacesRecordId;
    }
    const aboutOther = typeof p.aboutOther === "string" && p.aboutOther.trim() ? clip(p.aboutOther.trim(), 255) : null;
    const details = detailsJson({ aboutOther, temporary, owedBy });
    const recordKey = recordKeyOf(subject.key, item.ref, type, statement);
    if (records.some(r => r.recordKey === recordKey)) { refuse("duplicate of another item in the same answer"); continue; }
    if (supersedesId !== null) replaced.add(supersedesId);
    records.push({
      recordKey, subjectKind: subject.kind, subjectKey: subject.key, scopeKind: p.scope, bookingId: null, visitDate, addressText,
      memoryType: type, statement: clip(statement, MAX_STATEMENT_CHARS), details, evidenceQuote: clip(quote, MAX_QUOTE_CHARS),
      sourceKind: item.channel, sourceRef: item.ref, saidBy, saidByName: item.whoName ? clip(item.whoName, 128) : null, saidAtMs: item.atMs,
      authority: authorityOf(saidBy), status, statusReason: status === "active" ? null : "already done or passed when read", statusEvidence,
      supersedesId, dueAtMs, validUntilMs, confidence: confidence === null ? null : Math.round(confidence * 100), extractorVersion: EXTRACTOR_VERSION,
      ...(autoEnd ? { autoEnd: true } : {}),
    });
  }

  const updates: CheckedUpdate[] = [];
  for (const u of Array.isArray(proposals?.updates) ? proposals.updates : []) {
    const itemId = typeof u?.itemId === "string" ? u.itemId : null;
    const refuse = (reason: string) => { rejected.push({ what: "update", itemId, reason }); };
    const item = itemId ? newItems[itemId] : undefined;
    if (!item) { refuse("cites a message that is not one of the new messages"); continue; }
    if (!activeIds.has(u.recordId)) { refuse("updates an item that is not active for this person"); continue; }
    if (!oneOf(["fulfilled", "expired", "superseded", "disputed"] as const, u.status)) { refuse(`unknown status ${String(u.status)}`); continue; }
    if (u.status === "superseded" && !replaced.has(u.recordId)) { refuse("marked replaced without a replacement"); continue; }
    const quote = typeof u.quote === "string" ? trimQuote(u.quote) : "";
    if (!quoteAppearsIn(quote, item.text)) { refuse("quote not found word for word in the cited message"); continue; }
    if (updates.some(x => x.recordId === u.recordId)) { refuse("second update for the same item"); continue; }
    updates.push({ recordId: u.recordId, status: u.status as CheckedUpdate["status"], reason: clip(String(u.reason ?? "").trim() || u.status, 255),
      evidence: clip(`${quote} [${item.ref}]`, 1000), atMs: item.atMs });
  }
  // A replacement implies the old item is replaced, even if the AI forgot to say so.
  for (const id of Array.from(replaced)) {
    if (!updates.some(u => u.recordId === id)) {
      const by = records.find(r => r.supersedesId === id)!;
      updates.push({ recordId: id, status: "superseded", reason: "replaced by a newer item", evidence: clip(`${by.evidenceQuote} [${by.sourceRef}]`, 1000), atMs: by.saidAtMs });
    }
  }
  return { records, updates, rejected, adjusted };
}

/** Promises and things owed whose deadline has passed while still open. */
export function isOverdue(record: { memoryType: string; status: string; dueAtMs: number | null }, nowMs: number): boolean {
  return record.status === "active" && isPromiseType(record.memoryType) && record.dueAtMs !== null && record.dueAtMs < nowMs;
}

/** Items whose own end date has passed. Promises never expire by themselves. */
export function dueToExpire(record: { memoryType: string; status: string; validUntilMs: number | null }, nowMs: number): boolean {
  return record.status === "active" && !isPromiseType(record.memoryType) && record.validUntilMs !== null && record.validUntilMs < nowMs;
}

/** Staff buttons on the panel: Done closes a promise or owed item; Wrong marks any item as disputed. */
export function staffChange(action: "done" | "wrong", record: { status: string; memoryType: string }): { status: MemoryStatus; reason: string } | { error: string } {
  if (action === "wrong") {
    if (record.status === "disputed") return { error: "Already marked wrong." };
    return { status: "disputed", reason: "marked wrong by staff" };
  }
  if (record.status !== "active") return { error: "Only open items can be marked done." };
  return { status: "fulfilled", reason: "marked done by staff" };
}

/** Daily cost estimate from token counts (USD per million tokens, from Anthropic's published model list, 2026-12). */
export const MODEL_PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-haiku-5-5": { input: 0.10, output: 0.50, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.10, cacheWrite: 2.5 },
};
export const MEMORY_MODELS = Object.keys(MODEL_PRICES) as Array<keyof typeof MODEL_PRICES>;
/** The quality check's fact-checker (staging only; never used by the reader). */
export const JUDGE_PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.20, cacheWrite: 5 },
};
export function estimateCostUsd(model: string, usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }): number {
  const price = MODEL_PRICES[model] ?? JUDGE_PRICES[model] ?? MODEL_PRICES["claude-sonnet-5-5"];
  return (usage.inputTokens * price.input + usage.outputTokens * price.output + usage.cacheReadTokens * price.cacheRead
    + usage.cacheWriteTokens * price.cacheWrite) / 1_000_000;
}
