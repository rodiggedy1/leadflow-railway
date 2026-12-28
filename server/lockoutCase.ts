/**
 * Lockouts (owner-approved 2026-12-18). When a team texts that they're at today's job but can't get in:
 *  1. LeadFlow texts the customer right away (no approval):
 *     "Hi Emily, your Maids in Black team is at 123 Main St but can't get in. Can you call or text us back so we can get started?"
 *  2. 5 minutes later it asks the team: "Hi Rosa, did you get into Emily's? Reply YES or NO."
 *  3. YES closes it. NO, or no answer in 5 minutes, raises it to Command Chat with [Yes, call Emily] [No thanks].
 *  4. A call (only after someone presses "Yes, call …") uses the existing "Access Issue — Client" script; the card shows the
 *     call's outcome, recording and transcript. 5 minutes after the call the team is asked again.
 *  5. Still not in: [Yes, call Emily again (final notice)] ("Lockout Final Notice — Client" script). After that the office
 *     decides whether the team waits or leaves. LeadFlow never charges a lockout fee.
 * One case (one Command Chat card, "lockout_case") per job per day; everything about it is kept on that card (no new table).
 * Texts LeadFlow sends on its own follow the Settings switch "AI texts on its own for urgent same-day problems" and its test
 * numbers, and are never sent to anyone who opted out or whose conversation staff have taken over (AI paused). Otherwise the
 * card asks first ("Yes, text Emily"). The 5-minute checks run in the every-minute scheduled job (off where scheduled jobs are
 * off). Logged as [Lockout].
 */
import { sql } from "drizzle-orm";
import type { getDb } from "./db";
import { samePhone10 } from "./leads/phone10";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const rowsOf = (result: unknown): Record<string, any>[] => { const value = (result as any)?.[0]; return Array.isArray(value) ? value : []; };
const affected = (result: unknown): number => Number((result as any)?.[0]?.affectedRows ?? (result as any)?.affectedRows ?? 0);
const log = (message: string) => console.log(`[Lockout] ${message}`);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);
const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const ten = (phone: unknown) => { const digits = String(phone ?? "").replace(/\D/g, ""); return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits.length === 10 ? digits : ""; };

export const LOCKOUT_CARD_ACTION = "lockout_case";
export const LOCKOUT_DEDUP_PREFIX = "lockout:";
/** Settings (app_settings): OFF until staff turn it on; test numbers: while any are listed, LeadFlow texts only those. */
export const URGENT_TEXTS_SETTING = "aiUrgentSameDayTexts";
export const URGENT_TEXTS_TEST_PHONES_SETTING = "aiUrgentSameDayTestPhones";
export const LOCKOUT_WAIT_MS = 5 * 60_000;
/** A call with no result after this long counts as over (the next check goes ahead). */
const CALL_RESULT_WAIT_MS = 15 * 60_000;
/** A case still open after this long is closed (the day has moved on). */
const CASE_MAX_MS = 4 * 3_600_000;
const SCRIPT_FIRST = "Access Issue — Client";
const SCRIPT_FINAL = "Lockout Final Notice — Client";
/** The approved scripts (server/seedCallTemplates.mjs), used when the saved template can't be read. */
const SCRIPT_FALLBACK: Record<string, string> = {
  [SCRIPT_FIRST]: "Hi {{client_name}}, this is Madison from Maids in Black. Your cleaning team has arrived, but they're unable to access the home right now. Please give us a quick call or text back so we can get started. Thank you.",
  [SCRIPT_FINAL]: "Hi {{client_name}}, this is Madison from Maids in Black. We're still unable to access the property after arriving for your scheduled appointment. Please contact us within the next few minutes so we can determine whether the appointment can still proceed today.",
};

export type LockoutStep = "customer_texted" | "needs_text" | "asked_team" | "offer_call" | "calling" | "after_call" | "office" | "closed";
export interface LockoutText { at: number; to: "customer" | "team"; body: string; status: "sent" | "failed"; detail: string | null; messageId: string | null; by: string }
export interface LockoutCall { at: number; by: string; vapiCallId: string | null; final: boolean; error: string | null;
  /** Staging test cases only: what a call would show (no real call). */
  simulated?: { outcome: string; summary: string; transcript: string } }
export interface LockoutMeta {
  version: 1;
  jobKey: string; jobDate: string; leadflowJobId: number | null;
  customerName: string; customerPhone: string | null; address: string | null; jobTime: string | null;
  cleanerId: number | null; cleanerName: string; cleanerPhone: string | null;
  evidenceQuote: string | null; startedAt: number;
  step: LockoutStep; stepAt: number;
  /** Calls placed so far (0, 1 or 2). */
  round: number;
  /** Why LeadFlow didn't text on its own (shown on the card), when it didn't. */
  heldReason: string | null;
  escalated: boolean;
  texts: LockoutText[];
  notes: Array<{ at: number; text: string }>;
  calls: LockoutCall[];
  closedAt: number | null; closedBy: string | null; outcome: "got_in" | "closed" | "expired" | null;
  /** Staging test case (invented people; nothing is really sent or called). */
  test?: boolean;
}

// ── Wording ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export const firstName = (name: string | null | undefined) => {
  const words = String(name ?? "").trim().replace(/^team\s+/i, "").split(/\s+/).filter(Boolean);
  return words[0] || "there";
};
const street = (address: string | null) => (address ?? "").split(",")[0].trim();
/** The approved customer text. */
export function customerLockoutText(customerName: string, address: string | null): string {
  const place = street(address);
  return `Hi ${firstName(customerName)}, your Maids in Black team is ${place ? `at ${place}` : "at your home"} but can't get in. Can you call or text us back so we can get started?`;
}
/** The approved team check. */
export function teamCheckText(cleanerName: string, customerName: string): string {
  return `Hi ${firstName(cleanerName)}, did you get into ${firstName(customerName)}'s? Reply YES or NO.`;
}
export function lockoutCallScript(template: string, customerName: string): string {
  return template.replace(/\{\{\s*client_name\s*\}\}/g, firstName(customerName));
}

/** The team's answer to "did you get in?": a plain YES/NO only counts while LeadFlow is waiting for it; "we're in" always. */
export function teamAnswer(text: string, waitingForAnswer: boolean): "yes" | "no" | null {
  const value = text.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z' ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!value || value.length > 80) return null;
  if (/^(ok |okay |yes |yeah )?(we'?re|we are|i'?m|i am) (in|inside)\b|^(we |i )?got in\b|^(we'?re|we are) good now\b|^all good\b|^(she|he|they|the customer|client) let us in\b/.test(value)) return "yes";
  if (/^(still )?(can'?t|cannot|not able to) get in\b|^still (no|not|locked|waiting|outside)\b|^not yet\b/.test(value)) return "no";
  if (!waitingForAnswer) return null;
  if (/^(yes|yep|yeah|yup|ya|y|yes we did|yes we got in)\b/.test(value)) return "yes";
  if (/^(no|nope|nah|n)\b/.test(value)) return "no";
  return null;
}

/** The card's one-line, first-person intro (also its message body). */
export function lockoutLine(meta: LockoutMeta, now = Date.now()): string {
  const team = firstName(meta.cleanerName), customer = firstName(meta.customerName);
  const at = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
  const due = at(meta.stepAt + LOCKOUT_WAIT_MS);
  switch (meta.step) {
    case "customer_texted": return `${team} can't get into ${customer}'s. I texted ${customer} and I'll check with ${team} at ${due}.`;
    case "needs_text": return `${team} can't get into ${customer}'s. I haven't texted ${customer}${meta.heldReason ? ` (${meta.heldReason})` : ""}.`;
    case "asked_team": return `I asked ${team} if they got into ${customer}'s. If I don't hear back by ${due}, I'll check with you about calling ${customer}.`;
    case "offer_call": return meta.round >= 1 ? `${team} still can't get into ${customer}'s after my call. Should I call ${customer} one last time?` : `${team} still can't get into ${customer}'s. Should I call ${customer}?`;
    case "calling": return `I'm calling ${customer} now.`;
    case "after_call": return `I called ${customer}. I'll check with ${team} at ${due}.`;
    case "office": return `${team} still can't get into ${customer}'s. The office decides whether the team waits or leaves.`;
    case "closed": return meta.outcome === "got_in" ? `${team} got into ${customer}'s. All set.` : meta.outcome === "expired" ? `I closed the lockout at ${customer}'s (no update for a few hours).` : `The lockout at ${customer}'s is closed${meta.closedBy ? ` by ${meta.closedBy}` : ""}.`;
  }
  void now;
  return `${team} can't get into ${customer}'s.`;
}

// ── Settings and guards ──────────────────────────────────────────────────────────────────────────────────────────────

export function parseTestPhones(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return Array.from(new Set(value.split(/[,;\n]/).map(part => ten(part)).filter(Boolean))).slice(0, 20);
}
export const formatTestPhones = (phones: string[]) => phones.map(d => `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`).join(", ");

export interface LockoutDeps {
  now?: () => number;
  readSetting?: (key: string, fallback: string) => Promise<string>;
  send?: (to: string, body: string) => Promise<{ success: boolean; messageId?: string; error?: string }>;
  placeCall?: (db: Db, input: import("./leadflowCallMatrixRouter").AiCallInput, by: string) => Promise<{ vapiCallId: string | null }>;
  broadcast?: () => void;
}
const readSettingDefault = async (key: string, fallback: string) => (await import("./settingsRouter")).getSetting(key, fallback);
const sendDefault: NonNullable<LockoutDeps["send"]> = async (to, body) => (await import("./openphone")).sendSms({ to, content: body });
const placeCallDefault: NonNullable<LockoutDeps["placeCall"]> = async (db, input, by) => (await import("./leadflowCallMatrixRouter")).placeAiCall(db, input, by);
const broadcastDefault = () => { void import("./sseBroadcast").then(m => m.broadcastOpsUpdate("new_message", { channel: "command" })).catch(() => {}); };

async function optedOut(db: Db, phone: string): Promise<boolean> {
  const digits = ten(phone);
  if (!digits) return false;
  const forms = [`+1${digits}`, digits, `1${digits}`, `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`, `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`];
  const list = sql.join(forms.map(form => sql`${form}`), sql`, `);
  if (rowsOf(await db.execute(sql`SELECT id FROM sms_opt_outs WHERE phone IN (${list}) LIMIT 1`)).length) return true;
  return rowsOf(await db.execute(sql`SELECT id FROM conversation_sessions WHERE smsOptOut = 1 AND leadPhone IN (${list}) AND ${samePhone10(forms)} LIMIT 1`)).length > 0;
}

/**
 * May LeadFlow text this person on its own (without someone pressing a button)? A failed check counts as "no": the card
 * asks staff instead. Opted-out people are never texted, even from a button.
 */
export async function autoTextCheck(db: Db, phone: string | null, deps: LockoutDeps = {}): Promise<{ ok: boolean; reason: string | null; optedOut: boolean }> {
  if (!phone || !ten(phone)) return { ok: false, reason: "no phone number on the job", optedOut: false };
  try {
    if (await optedOut(db, phone)) return { ok: false, reason: "they opted out of texts", optedOut: true };
    const read = deps.readSetting ?? readSettingDefault;
    if ((await read(URGENT_TEXTS_SETTING, "false")).trim() !== "true") return { ok: false, reason: "texting on my own is off in Settings", optedOut: false };
    const testPhones = parseTestPhones(await read(URGENT_TEXTS_TEST_PHONES_SETTING, ""));
    if (testPhones.length && !testPhones.includes(ten(phone))) return { ok: false, reason: "not one of the test numbers in Settings", optedOut: false };
    const { readInstinctPause } = await import("./instinct/conversationPause");
    if ((await readInstinctPause(db, phone, (deps.now ?? Date.now)())).paused) return { ok: false, reason: "staff are texting them", optedOut: false };
    return { ok: true, reason: null, optedOut: false };
  } catch (error) {
    log(`couldn't check whether to text …${ten(phone).slice(-4)} (${errorText(error)}); asking staff`);
    return { ok: false, reason: "I couldn't check the texting settings", optedOut: false };
  }
}

// ── The card (state) ─────────────────────────────────────────────────────────────────────────────────────────────────

export function parseLockoutMeta(value: unknown): LockoutMeta | null {
  try {
    const meta = typeof value === "string" ? JSON.parse(value) : value;
    return meta && typeof meta === "object" && (meta as LockoutMeta).version === 1 && typeof (meta as LockoutMeta).jobKey === "string" ? meta as LockoutMeta : null;
  } catch { return null; }
}
const dedupKey = (jobDate: string, jobKey: string) => `${LOCKOUT_DEDUP_PREFIX}${jobDate}:${jobKey}`.slice(0, 128);

async function readCard(db: Db, id: number): Promise<{ id: number; raw: string; meta: LockoutMeta; active: boolean } | null> {
  const [row] = rowsOf(await db.execute(sql`SELECT id, metadata, cardStatus, quickAction FROM ops_chat_messages WHERE id = ${id} LIMIT 1`));
  if (!row || row.quickAction !== LOCKOUT_CARD_ACTION) return null;
  const meta = parseLockoutMeta(row.metadata);
  return meta ? { id: Number(row.id), raw: String(row.metadata), meta, active: row.cardStatus === "active" } : null;
}

/** Change a case only if nobody else changed it meanwhile (the scheduled check, a reply and a button can race). */
async function update(db: Db, id: number, change: (meta: LockoutMeta) => LockoutMeta | null, deps: LockoutDeps = {}): Promise<{ before: LockoutMeta; after: LockoutMeta } | null> {
  const now = (deps.now ?? Date.now)();
  for (let attempt = 0; attempt < 4; attempt++) {
    const card = await readCard(db, id);
    if (!card || !card.active) return null;
    const after = change(structuredClone(card.meta));
    if (!after) return null;
    const closed = after.step === "closed";
    const text = JSON.stringify(after);
    const result = await db.execute(sql`UPDATE ops_chat_messages SET metadata = ${text}, body = ${lockoutLine(after, now)}, lastActivityAt = ${now}
      ${closed ? sql`, cardStatus = 'resolved', activeDedupKey = NULL` : sql``} WHERE id = ${id} AND cardStatus = 'active' AND metadata = ${card.raw}`);
    if (affected(result) === 1) { (deps.broadcast ?? broadcastDefault)(); return { before: card.meta, after }; }
  }
  log(`card #${id}: changed by someone else four times; left as it is`);
  return null;
}

async function activeCards(db: Db): Promise<Array<{ id: number; meta: LockoutMeta }>> {
  return rowsOf(await db.execute(sql`SELECT id, metadata FROM ops_chat_messages
    WHERE activeDedupKey LIKE ${`${LOCKOUT_DEDUP_PREFIX}%`} AND quickAction = ${LOCKOUT_CARD_ACTION} AND cardStatus = 'active' ORDER BY id LIMIT 50`))
    .map(row => ({ id: Number(row.id), meta: parseLockoutMeta(row.metadata) })).filter((row): row is { id: number; meta: LockoutMeta } => row.meta !== null);
}

// ── Sending ──────────────────────────────────────────────────────────────────────────────────────────────────────────

async function sendText(phone: string, body: string, test: boolean | undefined, deps: LockoutDeps): Promise<{ status: "sent" | "failed"; detail: string | null; messageId: string | null }> {
  if (test) return { status: "sent", detail: "Staging test: not really sent", messageId: null };
  try {
    const result = await (deps.send ?? sendDefault)(phone, body);
    return result.success ? { status: "sent", detail: null, messageId: result.messageId ?? null } : { status: "failed", detail: (result.error ?? "not accepted").slice(0, 160), messageId: null };
  } catch (error) { return { status: "failed", detail: errorText(error), messageId: null }; }
}

async function escalate(db: Db, meta: LockoutMeta, reason: string, now: number): Promise<boolean> {
  const { phoneKey, escalateConversation } = await import("./boardRouting");
  const key = phoneKey(meta.customerPhone ?? "");
  if (!key || meta.test) return false;
  try { await escalateConversation(db, key, "AI", `Lockout: ${reason}`, now); return true; }
  catch (error) { log(`couldn't raise …${ten(meta.customerPhone).slice(-4)} to Command Chat (${errorText(error)})`); return false; }
}
/** Hand it back to its board, only when the open escalation is this lockout's own. */
async function resolveEscalation(db: Db, meta: LockoutMeta, now: number): Promise<void> {
  if (!meta.escalated || meta.test) return;
  const { phoneKey, resolveConversation } = await import("./boardRouting");
  const key = phoneKey(meta.customerPhone ?? "");
  if (!key) return;
  try {
    const [row] = rowsOf(await db.execute(sql`SELECT escalatedBy, escalationReason FROM conversation_boards WHERE conversationKey = ${key} LIMIT 1`));
    if (row?.escalatedBy === "AI" && String(row.escalationReason ?? "").startsWith("Lockout:")) await resolveConversation(db, key, "AI", null, now);
  } catch (error) { log(`couldn't hand …${ten(meta.customerPhone).slice(-4)} back to its board (${errorText(error)})`); }
}

// ── Starting a case ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface LockoutStart {
  jobKey: string; customerName: string | null; customerPhone: string | null; address: string | null; jobTime: string | null;
  cleanerId: number | null; cleanerName: string; cleanerPhone: string | null; evidenceQuote: string | null; test?: boolean;
}

/**
 * The team said they can't get in: one case per job per day. The customer is texted right away when LeadFlow may text on
 * its own; otherwise the card asks staff. Returns whether the customer was texted (then the usual "your team has arrived"
 * text isn't sent as well: one text per problem).
 */
export async function startLockoutCase(db: Db, input: LockoutStart, deps: LockoutDeps = {}): Promise<{ cardId: number | null; customerTexted: boolean; alreadyOpen: boolean }> {
  const now = (deps.now ?? Date.now)();
  const jobDate = easternDate(now);
  const key = dedupKey(jobDate, input.jobKey);
  const [open] = rowsOf(await db.execute(sql`SELECT id FROM ops_chat_messages WHERE activeDedupKey = ${key} LIMIT 1`));
  if (open) {
    await update(db, Number(open.id), meta => { meta.notes.push({ at: now, text: `${firstName(meta.cleanerName)} said again they can't get in.` }); return meta; }, deps);
    return { cardId: Number(open.id), customerTexted: false, alreadyOpen: true };
  }
  const visitId = Number(/^leadflow:(\d+)$/.exec(input.jobKey)?.[1]);
  const check = input.test ? { ok: true, reason: null, optedOut: false } : await autoTextCheck(db, input.customerPhone, deps);
  const meta: LockoutMeta = {
    version: 1, jobKey: input.jobKey, jobDate, leadflowJobId: Number.isSafeInteger(visitId) && visitId > 0 ? visitId : null,
    customerName: input.customerName?.trim() || "the customer", customerPhone: input.customerPhone && ten(input.customerPhone) ? `+1${ten(input.customerPhone)}` : null,
    address: input.address, jobTime: input.jobTime, cleanerId: input.cleanerId, cleanerName: input.cleanerName,
    cleanerPhone: input.cleanerPhone && ten(input.cleanerPhone) ? `+1${ten(input.cleanerPhone)}` : null, evidenceQuote: input.evidenceQuote?.slice(0, 300) ?? null,
    startedAt: now, step: check.ok ? "customer_texted" : check.optedOut || !input.customerPhone ? "offer_call" : "needs_text", stepAt: now, round: 0,
    heldReason: check.reason, escalated: false, texts: [], notes: [], calls: [], closedAt: null, closedBy: null, outcome: null,
    ...(input.test ? { test: true } : {}),
  };
  if (!meta.customerPhone) meta.step = "office";
  let cardId: number;
  try {
    const inserted = await db.execute(sql`INSERT INTO ops_chat_messages (channel, authorName, authorRole, quickAction, body, metadata, cardStatus, activeDedupKey, lastActivityAt)
      VALUES ('command', 'LeadFlow AI', 'system', ${LOCKOUT_CARD_ACTION}, ${lockoutLine(meta, now)}, ${JSON.stringify(meta)}, 'active', ${key}, ${now})`);
    cardId = Number((inserted as any)?.[0]?.insertId ?? (inserted as any)?.insertId);
  } catch (error) {
    if (/duplicate/i.test(errorText(error))) return { cardId: null, customerTexted: false, alreadyOpen: true };
    throw error;
  }
  log(`card #${cardId}: ${meta.cleanerName} can't get into ${meta.jobKey}; ${check.ok ? "texting the customer" : `asking staff (${check.reason})`}`);
  (deps.broadcast ?? broadcastDefault)();
  if (!check.ok) {
    const done = await update(db, cardId, current => {
      current.notes.push({ at: now, text: current.step === "office" ? `There's no phone number for ${firstName(current.customerName)} on the job.` : `I didn't text ${firstName(current.customerName)}: ${check.reason}.` });
      return current;
    }, deps);
    if (done && await escalate(db, done.after, "the team can't get in", now)) await update(db, cardId, current => ({ ...current, escalated: true }), deps);
    return { cardId, customerTexted: false, alreadyOpen: false };
  }
  const body = customerLockoutText(meta.customerName, meta.address);
  const sent = await sendText(meta.customerPhone!, body, meta.test, deps);
  const sentAt = (deps.now ?? Date.now)();
  const after = await update(db, cardId, current => {
    current.texts.push({ at: sentAt, to: "customer", body, by: "LeadFlow AI", ...sent });
    if (sent.status === "failed") { current.step = "offer_call"; current.heldReason = "my text didn't go through"; }
    current.stepAt = sentAt;
    return current;
  }, deps);
  if (sent.status === "failed" && after && await escalate(db, after.after, "the lockout text didn't go through", sentAt)) await update(db, cardId, current => ({ ...current, escalated: true }), deps);
  log(`card #${cardId}: customer text ${sent.status}${sent.detail ? ` (${sent.detail})` : ""}`);
  return { cardId, customerTexted: sent.status === "sent", alreadyOpen: false };
}

// ── The every-minute check ───────────────────────────────────────────────────────────────────────────────────────────

/** Ask the team "did you get in?" (on its own, so it follows the switch and test numbers like the customer text). */
async function askTeam(db: Db, id: number, meta: LockoutMeta, now: number, deps: LockoutDeps): Promise<void> {
  const check = meta.test ? { ok: true, reason: null } : await autoTextCheck(db, meta.cleanerPhone, deps);
  if (!check.ok) { await raise(db, id, now, `I couldn't ask ${firstName(meta.cleanerName)} whether they got in (${check.reason}).`, deps); return; }
  const claimed = await update(db, id, current => current.step === meta.step && current.stepAt === meta.stepAt ? { ...current, step: "asked_team", stepAt: now } : null, deps);
  if (!claimed) return;
  const body = teamCheckText(meta.cleanerName, meta.customerName);
  const sent = await sendText(meta.cleanerPhone!, body, meta.test, deps);
  await update(db, id, current => { current.texts.push({ at: now, to: "team", body, by: "LeadFlow AI", ...sent }); return current; }, deps);
  log(`card #${id}: team check ${sent.status}`);
}

/** No luck: offer a call (or, after the final call, hand it to the office) and raise it to Command Chat. */
async function raise(db: Db, id: number, now: number, note: string, deps: LockoutDeps): Promise<void> {
  const done = await update(db, id, current => {
    if (current.step === "closed") return null;
    current.notes.push({ at: now, text: note });
    current.step = current.round >= 2 || !current.customerPhone ? "office" : "offer_call";
    current.stepAt = now;
    return current;
  }, deps);
  if (!done || done.after.escalated) return;
  if (await escalate(db, done.after, "the team still can't get in", now)) await update(db, id, current => ({ ...current, escalated: true }), deps);
}

export async function closeLockout(db: Db, id: number, outcome: "got_in" | "closed" | "expired", by: string, note: string | null, deps: LockoutDeps = {}): Promise<boolean> {
  const now = (deps.now ?? Date.now)();
  const done = await update(db, id, current => {
    if (note) current.notes.push({ at: now, text: note });
    return { ...current, step: "closed", stepAt: now, closedAt: now, closedBy: by, outcome };
  }, deps);
  if (done) { await resolveEscalation(db, done.after, now); log(`card #${id}: closed (${outcome}) by ${by}`); }
  return Boolean(done);
}

async function callEnded(db: Db, call: LockoutCall | undefined, now: number): Promise<boolean> {
  if (!call) return true;
  if (call.error || call.simulated || !call.vapiCallId) return true;
  if (now - call.at >= CALL_RESULT_WAIT_MS) return true;
  const [row] = rowsOf(await db.execute(sql`SELECT endedReason, durationSeconds FROM field_mgmt_calls WHERE vapiCallId = ${call.vapiCallId} LIMIT 1`));
  return Boolean(row && (row.endedReason !== null || Number(row.durationSeconds) > 0));
}

/** One case: what's due now. `skipWait` (staging test cases only) treats the 5-minute wait as over. */
export async function checkLockoutCase(db: Db, id: number, meta: LockoutMeta, deps: LockoutDeps = {}, skipWait = false): Promise<void> {
  const now = (deps.now ?? Date.now)();
  if (now - meta.startedAt >= CASE_MAX_MS || meta.jobDate !== easternDate(now)) { await closeLockout(db, id, "expired", "LeadFlow AI", null, deps); return; }
  const waited = skipWait || now - meta.stepAt >= LOCKOUT_WAIT_MS;
  if (meta.step === "customer_texted" && waited) await askTeam(db, id, meta, now, deps);
  else if (meta.step === "after_call" && waited) await askTeam(db, id, meta, now, deps);
  else if (meta.step === "asked_team" && waited) await raise(db, id, now, `${firstName(meta.cleanerName)} didn't answer in 5 minutes.`, deps);
  else if (meta.step === "calling" && await callEnded(db, meta.calls[meta.calls.length - 1], now)) {
    await update(db, id, current => current.step === "calling" ? { ...current, step: "after_call", stepAt: now } : null, deps);
  }
}

/** The every-minute scheduled check (server/internalCron.ts). Never throws. */
export async function runLockoutChecks(db: Db, deps: LockoutDeps = {}): Promise<{ checked: number }> {
  let cards: Array<{ id: number; meta: LockoutMeta }> = [];
  try { cards = await activeCards(db); } catch (error) { log(`couldn't read open cases (${errorText(error)})`); return { checked: 0 }; }
  for (const card of cards) {
    if (card.meta.test) continue; // staging test cases move only with their own buttons
    try { await checkLockoutCase(db, card.id, card.meta, deps); }
    catch (error) { log(`card #${card.id}: check failed (${errorText(error)})`); }
  }
  return { checked: cards.length };
}

// ── Replies ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A text from a team with an open case: YES / "we're in" closes it; NO raises it at once. Normal conversation goes on. */
export async function handleLockoutTeamText(db: Db, fromPhone: string, text: string, deps: LockoutDeps = {}, onlyCardId?: number): Promise<"got_in" | "still_out" | null> {
  const digits = ten(fromPhone);
  if (!digits || !text.trim()) return null;
  const now = (deps.now ?? Date.now)();
  const cards = (await activeCards(db)).filter(card => ten(card.meta.cleanerPhone) === digits && (onlyCardId === undefined || card.id === onlyCardId));
  for (const card of cards.reverse()) {
    const answer = teamAnswer(text, card.meta.step === "asked_team");
    if (answer === "yes") {
      await closeLockout(db, card.id, "got_in", firstName(card.meta.cleanerName), `${firstName(card.meta.cleanerName)} replied: "${text.trim().slice(0, 120)}"`, deps);
      return "got_in";
    }
    if (answer === "no" && ["asked_team", "customer_texted", "after_call"].includes(card.meta.step)) {
      await raise(db, card.id, now, `${firstName(card.meta.cleanerName)} replied: "${text.trim().slice(0, 120)}"`, deps);
      return "still_out";
    }
  }
  return null;
}

/** A text from the customer of an open case: noted on the card (Instinct answers it as usual). */
export async function handleLockoutCustomerText(db: Db, fromPhone: string, text: string, deps: LockoutDeps = {}): Promise<boolean> {
  const digits = ten(fromPhone);
  if (!digits || !text.trim()) return false;
  const now = (deps.now ?? Date.now)();
  const cards = (await activeCards(db)).filter(card => ten(card.meta.customerPhone) === digits);
  for (const card of cards) {
    await update(db, card.id, current => { current.notes.push({ at: now, text: `${firstName(current.customerName)} replied: "${text.trim().slice(0, 200)}"` }); return current; }, deps);
  }
  return cards.length > 0;
}

/** For Instinct's reply to a team member with an open case (cleanerToday.leadflowWillDo). */
export async function openLockoutLinesForTeam(db: Db, teamPhone: string): Promise<string[]> {
  const digits = ten(teamPhone);
  if (!digits) return [];
  return (await activeCards(db)).filter(card => ten(card.meta.cleanerPhone) === digits)
    .map(card => `Record the team's answer about getting into ${card.meta.customerName}'s (LeadFlow asked them to reply YES or NO, and keeps the office updated).`);
}

// ── Buttons ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** "Yes, text Emily": the approved customer text, sent because staff said so (opted-out people are still never texted). */
export async function textCustomerFromButton(db: Db, id: number, by: string, deps: LockoutDeps = {}): Promise<{ ok: boolean; message: string }> {
  const card = await readCard(db, id);
  if (!card?.active || card.meta.step !== "needs_text") return { ok: false, message: "This lockout has moved on; nothing was sent." };
  const meta = card.meta;
  if (!meta.customerPhone) return { ok: false, message: "There's no phone number for this customer." };
  if (!meta.test && await optedOut(db, meta.customerPhone)) return { ok: false, message: "This customer opted out of texts. Call them instead." };
  const now = (deps.now ?? Date.now)();
  const claimed = await update(db, id, current => current.step === "needs_text" ? { ...current, step: "customer_texted", stepAt: now } : null, deps);
  if (!claimed) return { ok: false, message: "Someone else already handled this." };
  const body = customerLockoutText(meta.customerName, meta.address);
  const sent = await sendText(meta.customerPhone, body, meta.test, deps);
  await update(db, id, current => {
    current.texts.push({ at: now, to: "customer", body, by, ...sent });
    if (sent.status === "failed") { current.step = "offer_call"; current.heldReason = "my text didn't go through"; }
    return current;
  }, deps);
  return sent.status === "sent" ? { ok: true, message: `Texted ${firstName(meta.customerName)}.` } : { ok: false, message: `The text didn't go through (${sent.detail}).` };
}

async function callScript(db: Db, name: string): Promise<string> {
  try {
    const trigger = name === SCRIPT_FINAL ? "lockout_final" : "no_access";
    const [row] = rowsOf(await db.execute(sql`SELECT scriptTemplate FROM call_templates WHERE triggerType = ${trigger} AND targetType = 'client' AND isActive = 1 ORDER BY sortOrder, id LIMIT 1`));
    const saved = String(row?.scriptTemplate ?? "").trim();
    if (saved.length >= 10) return saved;
  } catch { /* the approved wording below */ }
  return SCRIPT_FALLBACK[name];
}

/** "Yes, call Emily" / "Yes, call Emily again (final notice)": the AI Caller with the existing lockout scripts. */
export async function callCustomerFromButton(db: Db, id: number, by: string, deps: LockoutDeps = {}): Promise<{ ok: boolean; message: string }> {
  const card = await readCard(db, id);
  if (!card?.active || !["offer_call", "needs_text", "office"].includes(card.meta.step)) return { ok: false, message: "This lockout has moved on; no call was made." };
  const meta = card.meta;
  if (!meta.customerPhone) return { ok: false, message: "There's no phone number for this customer." };
  const final = meta.round >= 1;
  const now = (deps.now ?? Date.now)();
  const claimed = await update(db, id, current => current.step === meta.step && current.stepAt === meta.stepAt ? { ...current, step: "calling", stepAt: now, round: current.round + 1 } : null, deps);
  if (!claimed) return { ok: false, message: "Someone else already handled this." };
  if (meta.test) {
    const customer = firstName(meta.customerName);
    await update(db, id, current => { current.calls.push({ at: now, by, vapiCallId: null, final, error: null, simulated: { outcome: "answered",
      summary: `Staging test (no real call): ${customer} answered and said they're on the way to open the door.`,
      transcript: `AI: ${lockoutCallScript(SCRIPT_FALLBACK[final ? SCRIPT_FINAL : SCRIPT_FIRST], meta.customerName)}\nUser: Oh no, I'm so sorry! I'll be there in five minutes to let them in.\nAI: Thank you, I'll let the team know.` } }); return current; }, deps);
    return { ok: true, message: `Staging test: a call to ${customer} was recorded (no real call).` };
  }
  try {
    const script = lockoutCallScript(await callScript(db, final ? SCRIPT_FINAL : SCRIPT_FIRST), meta.customerName);
    const result = await (deps.placeCall ?? placeCallDefault)(db, { leadflowJobId: meta.leadflowJobId, jobDate: meta.jobDate, personName: meta.customerName,
      phone: meta.customerPhone, scenario: final ? "final notice: the cleaning team still can't get into the home" : "the cleaning team can't get into the home",
      script, scriptMode: "literal", audience: "customer", language: "en" }, by);
    await update(db, id, current => { current.calls.push({ at: now, by, vapiCallId: result.vapiCallId, final, error: null }); return current; }, deps);
    log(`card #${id}: ${final ? "final " : ""}call placed by ${by}`);
    return { ok: true, message: `Calling ${firstName(meta.customerName)}.` };
  } catch (error) {
    const detail = errorText(error);
    await update(db, id, current => { current.calls.push({ at: now, by, vapiCallId: null, final, error: detail }); current.step = meta.step; current.round = meta.round; current.stepAt = now; return current; }, deps);
    return { ok: false, message: `The call didn't go through (${detail}).` };
  }
}

/** "No thanks": no call; the office takes it from here. */
export async function declineFromButton(db: Db, id: number, by: string, deps: LockoutDeps = {}): Promise<boolean> {
  const now = (deps.now ?? Date.now)();
  return Boolean(await update(db, id, current => ["offer_call", "needs_text"].includes(current.step)
    ? { ...current, step: "office", stepAt: now, notes: [...current.notes, { at: now, text: `${by} said no thanks.` }] } : null, deps));
}

// ── Staging test tools ───────────────────────────────────────────────────────────────────────────────────────────────

/** Staging only: the Railway staging environment with scheduled jobs off and the staging database. */
export function lockoutStagingToolsAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.RAILWAY_ENVIRONMENT_NAME !== "staging" || env.PREVIEW_MODE !== "true" || env.CRON_DISABLED !== "true") return false;
  try { return new URL(env.DATABASE_URL ?? "").pathname.replace(/^\//, "") === "leadflow_staging"; } catch { return false; }
}

/** Staging only: an invented lockout (nothing is really sent or called). */
export async function startStagingTestLockout(db: Db, deps: LockoutDeps = {}): Promise<number | null> {
  const now = (deps.now ?? Date.now)();
  const result = await startLockoutCase(db, { jobKey: `staging-test:${now}`, customerName: "Emily Carter", customerPhone: "(202) 555-0142",
    address: "123 Main St, Washington, DC 20001", jobTime: "10:00 AM", cleanerId: null, cleanerName: "Team Rosa", cleanerPhone: "(202) 555-0177",
    evidenceQuote: "We're at Emily's but nobody is answering the door", test: true }, deps);
  return result.cardId;
}

/** Staging test cases only: skip the wait, or answer as the team. */
export async function stagingTestStep(db: Db, id: number, action: "skip" | "team_yes" | "team_no", deps: LockoutDeps = {}): Promise<boolean> {
  const card = await readCard(db, id);
  if (!card?.active || !card.meta.test) return false;
  if (action === "skip") { await checkLockoutCase(db, id, card.meta, deps, true); return true; }
  return Boolean(await handleLockoutTeamText(db, card.meta.cleanerPhone ?? "", action === "team_yes" ? "YES" : "NO", deps, id));
}

/** The card with each call's result (outcome, summary, transcript, recording) for the Command Chat card. */
export async function readLockoutCard(db: Db, id: number) {
  const card = await readCard(db, id);
  if (!card) return null;
  const ids = card.meta.calls.map(call => call.vapiCallId).filter((value): value is string => Boolean(value));
  const results = new Map<string, Record<string, any>>();
  if (ids.length) {
    for (const row of rowsOf(await db.execute(sql`SELECT vapiCallId, outcome, durationSeconds, transcript, summary, endedReason, recordingUrl
      FROM field_mgmt_calls WHERE vapiCallId IN (${sql.join(ids.map(value => sql`${value}`), sql`, `)})`))) results.set(String(row.vapiCallId), row);
  }
  const calls = card.meta.calls.map(call => {
    const row = call.vapiCallId ? results.get(call.vapiCallId) : undefined;
    const ended = Boolean(call.simulated || (row && (row.endedReason !== null || Number(row.durationSeconds) > 0)));
    return { at: call.at, by: call.by, final: call.final, error: call.error, ended,
      outcome: call.simulated?.outcome ?? (ended ? String(row?.outcome ?? "") || null : null),
      summary: call.simulated?.summary ?? (row?.summary ? String(row.summary) : null),
      transcript: call.simulated?.transcript ?? (row?.transcript ? String(row.transcript) : null),
      recordingUrl: row?.recordingUrl ? String(row.recordingUrl) : null,
      durationSeconds: row?.durationSeconds == null ? null : Number(row.durationSeconds) };
  });
  return { id: card.id, active: card.active, meta: card.meta, calls };
}
