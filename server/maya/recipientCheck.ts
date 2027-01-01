/**
 * Recipient check (owner-approved 2027-01-01, "Build the recipient verification safeguard now"): before any AI teammate texts,
 * calls, emails or changes anything for a person, LeadFlow's own code checks that the phone number or email belongs to the
 * person meant. It is the same for every model (Haiku, Sonnet, Opus) and every teammate, because it runs in the tools, never in
 * the instructions.
 *
 * A destination is used only when it comes from one of:
 *  1. a LeadFlow record the AI names by its key (booking:ID, leadflow:job:ID, lead:ID, cleaner:ID, applicant:ID,
 *     conversation:ID): the number or email is read from that record, never taken from the AI;
 *  2. the card the teammate is working on (its customer, as LeadFlow's code saved it);
 *  3. something a person on the team wrote in this chat or thread (a staff message, or what was said in the meeting);
 *  4. a LeadFlow record holding that number or email whose name is the person meant.
 *
 * What never counts: anything an AI wrote (its messages, its earlier posts), a conversation only an AI wrote to or that an AI
 * teammate started, and a number or email that is on record for someone else. When it can't be settled, nothing is done and
 * the tool says why, so the AI can look the person up and try again (no extra AI call, no person asked to approve).
 *
 * Loosened (owner, 2027-01-01: "you took it too far"): a number that called us (phone agent, missed call, call recording,
 * callback) and a text conversation where a person on our team texted them count as records too; and a name is needed only to
 * catch a mix-up. With no name given, a number on any record is used. With a name, it is refused only when the number is on
 * record for a different named person; a record with no name saved never blocks.
 */
import { cardCustomerPhone } from "./cardAdmin";
import { handoffTeammate } from "./handoffs";
import { saidByPerson } from "./handledByPerson";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export type RecipientRecord = { source: string; id: number | string; name: string | null; phone?: string | null; email?: string | null };
export type ThreadRow = { id: number; authorName: string; authorRole: string | null; quickAction: string | null; body: string | null; metadata: string | null };
export type RecipientDeps = {
  /** LeadFlow records that hold this phone (its last 10 digits): bookings, visits, conversations the person wrote in,
   * quote leads, cleaners, teams, applicants, past customers. */
  phoneRecords(db: Db, digits10: string, meant?: string | null): Promise<RecipientRecord[]>;
  /** LeadFlow records that hold this email (lower case). */
  emailRecords(db: Db, email: string): Promise<RecipientRecord[]>;
  /** One record by its key, with its phone and email. */
  recordByKey(db: Db, key: string): Promise<RecipientRecord | null>;
  /** The messages of this chat or card thread (the card, its replies, and the message itself). */
  thread(db: Db, ids: { messageId: number; rootId: number | null }): Promise<ThreadRow[]>;
  /** What the customer with this phone wrote to us themselves (their own texts), and whether they emailed us from `email`. */
  customerWrote(db: Db, input: { phone: string | null; value: string }): Promise<boolean>;
};
export type RecipientContext = { db: Db; messageId: number; rootId: number | null; deps?: Partial<RecipientDeps> };
export type Verified = { ok: true; value: string; name: string | null; basis: "record" | "card" | "staff" } | { ok: false; error: string };

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
export const RECORD_KEY = /^(booking|leadflow:job|lead|cleaner|applicant|conversation):(\d+)$/;
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/** A US phone as +1 and 10 digits, or null. */
export function usPhone(raw: unknown): string | null {
  const digits = text(raw).replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return ten.length === 10 && /^[2-9]/.test(ten) ? `+1${ten}` : null;
}
export const emailOf = (raw: unknown) => text(raw).replace(/^.*<([^>]+)>.*$/, "$1").toLowerCase();
const ending = (phone: string) => `the number ending ${phone.slice(-4)}`;

/** Words that say nothing about who someone is. */
const NOT_A_NAME = new Set(["team", "the", "mr", "mrs", "ms", "miss", "dr", "and", "family", "customer", "client", "cleaner", "a", "of", "llc", "inc"]);
const nameWords = (name: string | null | undefined) => text(name).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
  .split(/[^a-z]+/).filter((word) => word.length >= 2 && !NOT_A_NAME.has(word));
/** The person meant and the name on a record are the same person when they share a name word ("Dana" and "Dana Reyes",
 * "Mrs. Park" and "Jo Park", "Alba" and "Team Alba"). */
export function sameName(meant: string | null | undefined, onRecord: string | null | undefined): boolean {
  const record = new Set(nameWords(onRecord));
  return nameWords(meant).some((word) => record.has(word));
}

/** Every US phone written in a message, as +1 and 10 digits. */
export function phonesIn(body: string | null | undefined): string[] {
  const found = text(body).match(/\+?1?[\s.(-]*\d{3}[\s.)-]*\d{3}[\s.-]*\d{4}/g) ?? [];
  return found.map(usPhone).filter((phone): phone is string => Boolean(phone));
}

/** The card's customer as LeadFlow's code saved it on the card (never what an AI wrote). */
function cardCustomer(root: ThreadRow | undefined): { phone: string | null; name: string | null; email: string | null } {
  if (!root) return { phone: null, name: null, email: null };
  let meta: Record<string, any> = {};
  try { meta = JSON.parse(root.metadata ?? "{}") ?? {}; } catch { /* no card data */ }
  const task = meta.task && typeof meta.task === "object" ? meta.task : {};
  const email = (task.email ?? meta.email) as Record<string, unknown> | undefined;
  const to = email && typeof email === "object" ? emailOf(email.recipientEmail ?? email.replyToEmail ?? email.fromEmail) : "";
  return { phone: usPhone(cardCustomerPhone(root.metadata)), name: text(task.customerName ?? meta.customerName) || null, email: EMAIL.test(to) ? to : null };
}

const NOT_ON_RECORD = "Look the person up (find_customer, read_customer, find_team_member or schedule_for_day) and give the record key it shows (for example booking:123), or the number or email on their record with their name.";

/** A number or email found on LeadFlow records: used unless it is on record for a different named person than the one meant
 * (a name is needed only to catch a mix-up; a record with no name saved never blocks). */
function onRecord(records: RecipientRecord[], value: string, meant: string | null, shown: string): Verified {
  const match = meant ? records.find((record) => sameName(meant, record.name)) : undefined;
  if (match) return { ok: true, value, name: match.name ?? meant, basis: "record" };
  const names = Array.from(new Set(records.map((record) => text(record.name)).filter(Boolean)));
  if (!meant) return { ok: true, value, name: names[0] ?? null, basis: "record" };
  if (!names.length) return { ok: true, value, name: meant, basis: "record" };
  return { ok: false, error: `Nothing was done: ${shown} is on record for ${names.slice(0, 3).join(", ")}, not ${meant}. Check who you mean. ${NOT_ON_RECORD}` };
}

/** The recipient check for one AI turn: the thread is read once, when first needed. */
export function createRecipientCheck(ctx: RecipientContext) {
  const deps: RecipientDeps = { ...liveRecipientDeps, ...(ctx.deps ?? {}) };
  let rows: Promise<ThreadRow[]> | null = null;
  const thread = () => (rows ??= deps.thread(ctx.db, { messageId: ctx.messageId, rootId: ctx.rootId }).catch(() => []));
  const root = async () => (await thread()).find((row) => row.id === (ctx.rootId ?? ctx.messageId));
  /** What people on the team wrote here (never an AI, a card or a system line). */
  const staffWords = async () => (await thread()).filter((row) => saidByPerson({ authorName: row.authorName, authorRole: row.authorRole, quickAction: row.quickAction, body: row.body } as never))
    .map((row) => row.body ?? "");

  async function staffGavePhone(phone: string) { return (await staffWords()).some((body) => phonesIn(body).includes(phone)); }
  async function staffGaveEmail(email: string) { return (await staffWords()).some((body) => body.toLowerCase().includes(email)); }

  async function fromRecord(key: string, kind: "phone" | "email", meant: string | null, given: string | null): Promise<Verified> {
    if (!RECORD_KEY.test(key)) return { ok: false, error: `"${key}" isn't a LeadFlow record key (booking:123, leadflow:job:456, lead:7, cleaner:8, applicant:9 or conversation:10).` };
    const record = await deps.recordByKey(ctx.db, key).catch(() => null);
    if (!record) return { ok: false, error: `No LeadFlow record ${key}. Nothing was done.` };
    const value = kind === "phone" ? usPhone(record.phone) : EMAIL.test(emailOf(record.email)) ? emailOf(record.email) : null;
    if (!value) return { ok: false, error: `${key}${record.name ? ` (${record.name})` : ""} has no ${kind === "phone" ? "US phone number" : "email"} saved. Nothing was done.` };
    if (given && given !== value) return { ok: false, error: `The ${kind} you gave isn't the one on ${key}${record.name ? ` (${record.name})` : ""}. Nothing was done: use the record's own (leave ${kind} out and give only the record).` };
    if (meant && record.name && !sameName(meant, record.name)) return { ok: false, error: `${key} is ${record.name}, not ${meant}. Nothing was done: check who you mean.` };
    return { ok: true, value, name: record.name, basis: "record" };
  }

  /** Whose number it is, checked. `meant`: the person's name as the AI gave it. */
  async function phone(input: { phone?: unknown; record?: unknown; name?: unknown; international?: boolean }): Promise<Verified> {
    const meant = text(input.name) || null, key = text(input.record), raw = text(input.phone);
    const given = raw ? usPhone(raw) : null;
    if (raw && !given) {
      // A number outside the US (calls only): only when someone on the team wrote it here.
      const digits = raw.replace(/\D/g, "");
      if (!input.international || !raw.startsWith("+") || digits.length < 8 || digits.length > 15) return { ok: false, error: "That isn't a US phone number." };
      const given = (await staffWords()).some((body) => body.replace(/\D/g, "").includes(digits));
      return given ? { ok: true, value: `+${digits}`, name: meant, basis: "staff" }
        : { ok: false, error: "Nothing was done: a number outside the US is used only when someone on the team wrote it here. Don't guess numbers." };
    }
    if (key) return fromRecord(key, "phone", meant, given);
    if (!given) return { ok: false, error: `Give the person's record key or their phone number. ${NOT_ON_RECORD}` };
    const card = cardCustomer(await root());
    if (card.phone === given) {
      if (meant && card.name && !sameName(meant, card.name)) return { ok: false, error: `That number is this card's customer, ${card.name}, not ${meant}. Nothing was done: check who you mean.` };
      return { ok: true, value: given, name: card.name ?? meant, basis: "card" };
    }
    if (await staffGavePhone(given)) return { ok: true, value: given, name: meant, basis: "staff" };
    const records = await deps.phoneRecords(ctx.db, given.slice(-10), meant).catch(() => null);
    if (records === null) return { ok: false, error: "LeadFlow couldn't check whose number this is just now. Nothing was done; try again." };
    if (!records.length) return { ok: false, error: `Nothing was done: ${ending(given)} isn't on any LeadFlow record (customer, booking, lead, caller, text conversation, cleaner, team or applicant) and nobody on the team gave it here. Don't guess numbers. ${NOT_ON_RECORD}` };
    return onRecord(records, given, meant, ending(given));
  }

  /** Whose email it is, checked (the same way as a phone). */
  async function email(input: { email?: unknown; record?: unknown; name?: unknown }): Promise<Verified> {
    const meant = text(input.name) || null, key = text(input.record), raw = text(input.email);
    const given = raw ? emailOf(raw) : null;
    if (given && !EMAIL.test(given)) return { ok: false, error: "That isn't an email address." };
    if (key) return fromRecord(key, "email", meant, given);
    if (!given) return { ok: false, error: `Give the person's record key or their email. ${NOT_ON_RECORD}` };
    const card = cardCustomer(await root());
    if (card.email === given) return { ok: true, value: given, name: card.name ?? meant, basis: "card" };
    if (await staffGaveEmail(given)) return { ok: true, value: given, name: meant, basis: "staff" };
    const records = await deps.emailRecords(ctx.db, given).catch(() => null);
    if (records === null) return { ok: false, error: "LeadFlow couldn't check whose email this is just now. Nothing was done; try again." };
    if (!records.length) return { ok: false, error: `Nothing was done: ${given} isn't on any LeadFlow record and nobody on the team gave it here. Don't guess emails. ${NOT_ON_RECORD}` };
    return onRecord(records, given, meant, given);
  }

  /** New contact details saved on a record (a new email): only from a legitimate source, never an AI's guess — a person on the
   * team wrote it here, or the customer wrote it to us themselves (in their texts, or by emailing us from it). */
  async function newContact(input: { value: string; customerPhone: string | null }): Promise<Verified> {
    const value = input.value.trim().toLowerCase();
    if (!value) return { ok: false, error: "Nothing to save." };
    if (await staffGaveEmail(value) || (usPhone(value) && await staffGavePhone(usPhone(value)!))) return { ok: true, value, name: null, basis: "staff" };
    if (await deps.customerWrote(ctx.db, { phone: input.customerPhone, value }).catch(() => false)) return { ok: true, value, name: null, basis: "record" };
    return { ok: false, error: `Not saved: ${value} doesn't appear in anything the customer sent us or anyone on the team wrote here. New contact details must come from the customer or the team, never a guess.` };
  }

  return { phone, email, newContact };
}
export type RecipientCheck = ReturnType<typeof createRecipientCheck>;

/** A queued or waiting action (a call placed after the reply is posted), checked again just before it runs, the same way. */
export async function stillVerified(ctx: RecipientContext, input: { phone: string; name?: string | null; record?: string | null; international?: boolean }): Promise<Verified> {
  return createRecipientCheck(ctx).phone({ phone: input.phone, name: input.name ?? null, record: input.record ?? null, international: input.international === true });
}

/** A group text's person, checked again just before their text goes out: the number is still on a LeadFlow record under
 * their name (a record with no name saved counts for a person listed with none), or a person on the team wrote it in the
 * request's thread. */
export async function groupRecipientStillVerified(ctx: RecipientContext, input: { phone: string; name: string | null }): Promise<Verified> {
  const deps: RecipientDeps = { ...liveRecipientDeps, ...(ctx.deps ?? {}) };
  const phone = usPhone(input.phone);
  if (!phone) return { ok: false, error: "Not a US phone number." };
  const named = nameWords(input.name).length > 0;
  if (named) {
    const checked = await createRecipientCheck(ctx).phone({ phone, name: input.name });
    return checked;
  }
  const records = await deps.phoneRecords(ctx.db, phone.slice(-10), null).catch(() => null);
  if (records === null) return { ok: false, error: "LeadFlow couldn't check this number just now." };
  if (records.length) return { ok: true, value: phone, name: null, basis: "record" };
  const thread = await deps.thread(ctx.db, { messageId: ctx.messageId, rootId: ctx.rootId }).catch(() => []);
  const staff = thread.filter((row) => saidByPerson({ authorName: row.authorName, authorRole: row.authorRole, quickAction: row.quickAction, body: row.body } as never));
  return staff.some((row) => phonesIn(row.body).includes(phone)) ? { ok: true, value: phone, name: null, basis: "staff" }
    : { ok: false, error: `${ending(phone)} isn't on any LeadFlow record.` };
}

// ── Live database readers ─────────────────────────────────────────────────────────────────────────────────────────────────
const rowsOf = (result: unknown): Array<Record<string, unknown>> => {
  const rows = Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result;
  return Array.isArray(rows) ? rows as Array<Record<string, unknown>> : [];
};
/** The ways a phone is stored (so the lookup uses each table's phone index): +1XXXXXXXXXX, digits, 1 + digits, and the usual
 * US formats. A number stored some other way is still found by the digits-only pass that runs when none of these match. */
export function storedForms(ten: string): string[] {
  const [a, b, c] = [ten.slice(0, 3), ten.slice(3, 6), ten.slice(6)];
  return [`+1${ten}`, ten, `1${ten}`, `(${a}) ${b}-${c}`, `${a}-${b}-${c}`, `${a}.${b}.${c}`, `(${a})${b}-${c}`, `+1 (${a}) ${b}-${c}`, `+1 ${a}-${b}-${c}`, `${a} ${b} ${c}`];
}
/** In the order read: indexed or small tables first. `looseFormat`: phones typed in by hand or imported, read digits-only too. */
const PHONE_TABLES: Array<{ source: string; table: string; id: string; name: string; phone: string; looseFormat?: boolean }> = [
  { source: "booking", table: "bookings", id: "id", name: "customerName", phone: "customerPhone" },
  { source: "applicant", table: "candidates", id: "id", name: "CONCAT_WS(' ', firstName, lastName)", phone: "phone" },
  { source: "cleaner", table: "cleaner_profiles", id: "id", name: "name", phone: "phone", looseFormat: true },
  { source: "lead", table: "quote_leads", id: "id", name: "name", phone: "phone", looseFormat: true },
  { source: "leadflow:job", table: "leadflow_jobs", id: "id", name: "customerName", phone: "customerPhone", looseFormat: true },
  { source: "past customer", table: "completed_jobs", id: "id", name: "name", phone: "phone", looseFormat: true },
];
/** Numbers that called us, or that our team called (owner, 2027-01-01: callers count). Read last, exact stored forms only
 * (these numbers are saved by the phone systems in a fixed format); voice_calls and missed_calls are indexed by number. */
const CALL_TABLES: Array<{ source: string; table: string; name: string }> = [
  { source: "caller", table: "voice_calls", name: "NULL" },
  { source: "caller", table: "missed_calls", name: "NULL" },
  { source: "caller", table: "callback_tasks", name: "callerName" },
  { source: "caller", table: "openphone_call_recordings", name: "NULL" },
];
const EMAIL_TABLES: Array<{ source: string; table: string; id: string; name: string; email: string }> = [
  { source: "booking", table: "bookings", id: "id", name: "customerName", email: "customerEmail" },
  { source: "leadflow:job", table: "leadflow_jobs", id: "id", name: "customerName", email: "customerEmail" },
  { source: "lead", table: "quote_leads", id: "id", name: "name", email: "email" },
  { source: "cleaner", table: "cleaner_profiles", id: "id", name: "name", email: "email" },
  { source: "applicant", table: "candidates", id: "id", name: "CONCAT_WS(' ', firstName, lastName)", email: "email" },
  { source: "past customer", table: "completed_jobs", id: "id", name: "name", email: "email" },
  { source: "email", table: "gmail_thread_meta", id: "id", name: "senderName", email: "senderEmail" },
];

/** Who sent an outgoing text: an AI or automatic sender (never counts), or a person on our team. No name: unknown, not counted. */
export function aiSender(name: unknown): boolean {
  const who = text(name);
  if (!who) return true;
  return /^(instinct|leadflow( ai)?|jade|madison)\b/i.test(who) || /automatic/i.test(who) || handoffTeammate(who) !== null;
}

/** A conversation counts when the person wrote in it themselves (and it wasn't started by an AI teammate's text), or when a
 * person on our team texted them (owner, 2027-01-01: texts our team sent count too, not only texts they sent us). */
export function conversationCounts(history: unknown): boolean {
  let list: Array<{ role?: unknown; senderName?: unknown }> = [];
  try { list = typeof history === "string" ? JSON.parse(history) : Array.isArray(history) ? history as never : []; } catch { return false; }
  if (!Array.isArray(list)) return false;
  if (list.some((one) => one?.role === "assistant" && !aiSender(one.senderName))) return true;
  if (!list.some((one) => one?.role === "user")) return false;
  const first = list[0];
  return !(first?.role === "assistant" && handoffTeammate(text(first.senderName)));
}

export const liveRecipientDeps: RecipientDeps = {
  async phoneRecords(db, ten, meant) {
    const { sql } = await import("drizzle-orm");
    const forms = storedForms(ten);
    const found: RecipientRecord[] = [];
    const done = () => Boolean(meant) && found.some((record) => sameName(meant, record.name));
    // Indexed and small sources first; the check stops as soon as the person meant is found.
    const { PHONE10_INDEX_HINT } = await import("../leads/phone10");
    const conversations = rowsOf(await db.execute(sql`SELECT ${PHONE10_INDEX_HINT} id, leadName AS name, messageHistory FROM conversation_sessions WHERE leadPhone10 = ${ten} LIMIT 20`));
    for (const row of conversations) if (conversationCounts(row.messageHistory)) found.push({ source: "conversation", id: Number(row.id), name: text(row.name) || null });
    const { listTeamPhones } = await import("../teamPhones");
    for (const team of await listTeamPhones(db).catch(() => [])) {
      if (team.phone && team.phone.replace(/\D/g, "").slice(-10) === ten) found.push({ source: "team", id: team.teamName, name: team.teamName });
    }
    const read = async (one: typeof PHONE_TABLES[number], where: ReturnType<typeof sql>) => {
      const rows = rowsOf(await db.execute(sql`SELECT ${sql.raw(one.id)} AS id, ${sql.raw(one.name)} AS name FROM ${sql.raw(one.table)} WHERE ${where} LIMIT 20`));
      for (const row of rows) found.push({ source: one.source, id: Number(row.id), name: text(row.name) || null });
    };
    for (const one of PHONE_TABLES) {
      if (done()) return found;
      await read(one, sql`${sql.raw(one.phone)} IN (${sql.join(forms.map((form) => sql`${form}`), sql`, `)})`);
    }
    // Stored some other way (spaces, dots, a leading 1 with dashes): digits only, only when nothing matched at all.
    if (!found.length) for (const one of PHONE_TABLES.filter((table) => table.looseFormat)) {
      await read(one, sql`RIGHT(REGEXP_REPLACE(${sql.raw(one.phone)}, '[^0-9]', ''), 10) = ${ten}`);
    }
    // Callers: only when no record holds the number yet (a caller has no name saved, so it never settles a named person).
    for (const one of CALL_TABLES) {
      if (found.length) break;
      await read({ source: one.source, table: one.table, id: "id", name: one.name, phone: "callerPhone" }, sql`callerPhone IN (${sql.join(forms.map((form) => sql`${form}`), sql`, `)})`);
    }
    return found;
  },
  async emailRecords(db, email) {
    const { sql } = await import("drizzle-orm");
    const found: RecipientRecord[] = [];
    for (const one of EMAIL_TABLES) {
      const rows = rowsOf(await db.execute(sql`SELECT ${sql.raw(one.id)} AS id, ${sql.raw(one.name)} AS name FROM ${sql.raw(one.table)} WHERE ${sql.raw(one.email)} IN (${email}, ${email.toUpperCase()}) OR LOWER(${sql.raw(one.email)}) = ${email} LIMIT 20`));
      for (const row of rows) found.push({ source: one.source, id: Number(row.id), name: text(row.name) || null });
    }
    return found;
  },
  async recordByKey(db, key) {
    const match = key.match(RECORD_KEY);
    if (!match) return null;
    const [, kind, idText] = match;
    const id = Number(idText);
    const { sql } = await import("drizzle-orm");
    const one = (query: ReturnType<typeof sql>) => db.execute(query).then((result: unknown) => rowsOf(result)[0] ?? null);
    const row = kind === "booking" ? await one(sql`SELECT customerName AS name, customerPhone AS phone, customerEmail AS email FROM bookings WHERE id = ${id}`)
      : kind === "leadflow:job" ? await one(sql`SELECT customerName AS name, customerPhone AS phone, customerEmail AS email FROM leadflow_jobs WHERE id = ${id}`)
      : kind === "lead" ? await one(sql`SELECT name, phone, email FROM quote_leads WHERE id = ${id}`)
      : kind === "cleaner" ? await one(sql`SELECT name, phone, email FROM cleaner_profiles WHERE id = ${id}`)
      : kind === "applicant" ? await one(sql`SELECT CONCAT_WS(' ', firstName, lastName) AS name, phone, email FROM candidates WHERE id = ${id}`)
      : await one(sql`SELECT leadName AS name, leadPhone AS phone, NULL AS email, messageHistory FROM conversation_sessions WHERE id = ${id}`);
    if (!row) return null;
    if (kind === "conversation" && !conversationCounts(row.messageHistory)) return null;
    return { source: kind, id, name: text(row.name) || null, phone: text(row.phone) || null, email: text(row.email) || null };
  },
  async thread(db, { messageId, rootId }) {
    const { sql } = await import("drizzle-orm");
    const root = rootId ?? messageId;
    if (!(root > 0)) return [];
    return rowsOf(await db.execute(sql`SELECT id, authorName, authorRole, quickAction, body, metadata FROM ops_chat_messages
      WHERE id IN (${root}, ${messageId}) OR threadParentId = ${root} ORDER BY id LIMIT 500`))
      .map((row) => ({ id: Number(row.id), authorName: text(row.authorName), authorRole: text(row.authorRole) || null, quickAction: text(row.quickAction) || null,
        body: typeof row.body === "string" ? row.body : null, metadata: typeof row.metadata === "string" ? row.metadata : null }));
  },
  async customerWrote(db, { phone, value }) {
    const { sql } = await import("drizzle-orm");
    if (value.includes("@")) {
      const sent = rowsOf(await db.execute(sql`SELECT id FROM gmail_thread_meta WHERE LOWER(senderEmail) = ${value} LIMIT 1`));
      if (sent.length) return true;
    }
    const ten = phone ? phone.replace(/\D/g, "").slice(-10) : "";
    if (ten.length !== 10) return false;
    const { PHONE10_INDEX_HINT } = await import("../leads/phone10");
    const rows = rowsOf(await db.execute(sql`SELECT ${PHONE10_INDEX_HINT} messageHistory FROM conversation_sessions WHERE leadPhone10 = ${ten} LIMIT 20`));
    return rows.some((row) => {
      try {
        const list = JSON.parse(String(row.messageHistory ?? "[]")) as Array<{ role?: unknown; content?: unknown }>;
        return list.some((one) => one?.role === "user" && typeof one.content === "string" && one.content.toLowerCase().includes(value));
      } catch { return false; }
    });
  },
};
