/**
 * look_up_data: the board teammates read LeadFlow's own database directly (owner, 2026-12-27: "shouldn't these agents
 * just be smart and have access to the data", "Give the agents direct read access to LeadFlow's data").
 *
 * It can only read:
 * - checkReadOnlySql allows one SELECT / WITH / SHOW / DESCRIBE / EXPLAIN statement and refuses anything that writes,
 *   locks or reaches files;
 * - the statement runs inside a read-only transaction that is always rolled back, with a time limit;
 * - passwords, login tokens, link tokens and refresh tokens are never read or shown (refused in the question, hidden in
 *   the answer).
 * Texting, booking changes and payments still go through the existing actions and cards.
 */
import type { Pool, PoolConnection } from "mysql2/promise";

/** Seconds a lookup may run before the database stops it. */
export const LOOKUP_SECONDS = 20;
/** The only way a lookup reads: a snapshot read that the database refuses to write in (TiDB stale read). */
export const SNAPSHOT_START = "START TRANSACTION READ ONLY AS OF TIMESTAMP NOW() - INTERVAL 1 SECOND";
/** How much of an answer goes back to the teammate in one go (characters of JSON). Bigger answers say how to get the rest. */
export const ANSWER_CHARS = 150_000;

const ALLOWED_START = /^(SELECT|WITH|DESCRIBE|DESC|EXPLAIN|SHOW\s+(FULL\s+)?(TABLES|COLUMNS|FIELDS)|SHOW\s+(INDEX|INDEXES|KEYS)|SHOW\s+CREATE\s+TABLE)\b/i;
/** Words that write, lock, run code or reach files. REPLACE( and INSERT( are the text functions and stay allowed. */
const FORBIDDEN = [
  /\bUPDATE\b/i, /\bDELETE\b/i, /\bINSERT\b(?!\s*\()/i, /\bREPLACE\b(?!\s*\()/i, /\bMERGE\b/i, /\bDROP\b/i, /\bALTER\b/i,
  /\bCREATE\b(?!\s+TABLE\b)/i, /\bTRUNCATE\b/i, /\bRENAME\b/i, /\bGRANT\b/i, /\bREVOKE\b/i, /\bSET\b/i, /\bCALL\b/i,
  /\bDO\b/i, /\bHANDLER\b/i, /\bLOAD\b/i, /\bLOCK\b/i, /\bUNLOCK\b/i, /\bINTO\b/i, /\bOUTFILE\b/i, /\bDUMPFILE\b/i,
  /\bFOR\s+SHARE\b/i, /\bANALYZE\b/i, /\bKILL\b/i, /\bFLUSH\b/i, /\bRESET\b/i, /\bPURGE\b/i, /\bINSTALL\b/i,
  /\bADMIN\b/i, /\bBACKUP\b/i, /\bRESTORE\b/i, /\bIMPORT\b/i, /\bSPLIT\b/i, /\bFLASHBACK\b/i, /\bRECOVER\b/i,
  /\bSLEEP\s*\(/i, /\bBENCHMARK\s*\(/i, /\bGET_LOCK\s*\(/i, /\bRELEASE_LOCK\s*\(/i, /\bRELEASE_ALL_LOCKS\s*\(/i, /\bLOAD_FILE\s*\(/i,
];
/** Columns that hold passwords, login or link tokens and keys: never read, never shown. */
export const PRIVATE_COLUMN = /password|token|secret|refresh|api_?key|codehash|keyhash|p256dh|credential/i;
/** Tables that hold only sign-in codes, tokens or Google sign-in state. */
const PRIVATE_TABLE = /^(\w*tokens?\w*|customer_portal_login_codes|customer_portal_login_rate_limits|gmail_state|gbp_state|push_subscriptions)$/i;
/** System schemas: only information_schema.TABLES and .COLUMNS (to see what is where). */
const SYSTEM_SCHEMA = /\b(mysql|performance_schema|metrics_schema|sys)\s*\./i;

export type SqlCheck = { ok: true; sql: string } | { ok: false; reason: string };

/** Hides text inside quotes (so a search word like 'update' or 'password' in a LIKE is fine) and drops comments. */
function maskLiterals(sql: string): { masked: string; executable: boolean } {
  let out = "";
  let executable = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "\\") { j += 2; continue; }
        if (sql[j] === c) { if (sql[j + 1] === c) { j += 2; continue; } break; }
        j++;
      }
      out += " '' ";
      i = j;
    } else if (c === "/" && next === "*") {
      if (sql[i + 2] === "!" || sql[i + 2] === "+") executable = true;
      const end = sql.indexOf("*/", i + 2);
      out += " ";
      i = end < 0 ? sql.length : end + 1;
    } else if ((c === "-" && next === "-" && /\s/.test(sql[i + 2] ?? " ")) || c === "#") {
      const end = sql.indexOf("\n", i);
      out += " ";
      i = end < 0 ? sql.length : end;
    } else if (c === "`") {
      const end = sql.indexOf("`", i + 1);
      out += ` ${sql.slice(i + 1, end < 0 ? sql.length : end)} `;
      i = end < 0 ? sql.length : end;
    } else {
      out += c;
    }
  }
  return { masked: out, executable };
}

/** One statement that only reads, or the reason it can't run. */
export function checkReadOnlySql(input: unknown): SqlCheck {
  const sql = String(input ?? "").trim().replace(/;+\s*$/, "").trim();
  if (!sql) return { ok: false, reason: "Write one SELECT statement." };
  const { masked, executable } = maskLiterals(sql);
  if (executable) return { ok: false, reason: "Comments that run code (/*! … */ or /*+ … */) aren't allowed. Remove them." };
  if (masked.includes(";")) return { ok: false, reason: "One statement at a time." };
  const text = masked.trim();
  if (!ALLOWED_START.test(text)) return { ok: false, reason: "Only reading is allowed: SELECT, WITH … SELECT, SHOW TABLES, SHOW COLUMNS, DESCRIBE or EXPLAIN." };
  for (const word of FORBIDDEN) {
    const hit = text.match(word);
    if (hit) return { ok: false, reason: `"${hit[0].trim()}" isn't allowed: this lookup only reads.` };
  }
  if (SYSTEM_SCHEMA.test(text)) return { ok: false, reason: "System schemas aren't available. Use SHOW TABLES and DESCRIBE <table>." };
  const infoSchema = text.match(/\binformation_schema\s*\.\s*(\w+)/gi) ?? [];
  if (infoSchema.some((ref) => !/\.\s*(TABLES|COLUMNS)$/i.test(ref))) return { ok: false, reason: "From information_schema only TABLES and COLUMNS are available." };
  const words = text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
  const privateTable = words.find((word) => PRIVATE_TABLE.test(word));
  if (privateTable) return { ok: false, reason: `${privateTable} holds sign-in codes or tokens and is private.` };
  const privateColumn = words.find((word) => PRIVATE_COLUMN.test(word));
  if (privateColumn) return { ok: false, reason: `${privateColumn} is private (passwords, tokens and keys are never read).` };
  return { ok: true, sql };
}

/** Values that look like keys or tokens, inside any text: hidden. */
const SECRET_VALUE = [
  /\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{8,}/g, /\bwhsec_[A-Za-z0-9]{8,}/g, /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/g,
  /("(?:[a-z_]*(?:password|token|secret|api_?key|refresh)[a-z_]*)"\s*:\s*)"[^"]*"/gi,
];
function scrubText(value: string): string {
  return SECRET_VALUE.reduce((text, pattern) => text.replace(pattern, (whole, key?: string) =>
    typeof key === "string" && key.startsWith("\"") ? `${key}"[private]"` : "[private]"), value);
}

/** One database value as plain JSON. */
export function plainValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(value)) return value.length === 1 ? value[0] : `[${value.length} bytes]`;
  if (typeof value === "string") return scrubText(value);
  if (typeof value === "object") {
    try { return JSON.parse(scrubText(JSON.stringify(value))); } catch { return "[unreadable]"; }
  }
  return value;
}

/** How much of one very long value is shown first when a single record is bigger than a whole answer (change 2, 2026-12-29:
 * such a record used to pass every limit and was then never read at all). The rest is read part by part. */
export const LONG_VALUE_PART_CHARS = 40_000;

/** The first part of each very long value of a record that doesn't fit in one answer, and how to read on. The parts together
 * stay within one answer (AI cost Phase 1, owner-approved 2026-12-31: a record with many long values came to 648,000
 * characters): once that is used up, a long value is not shown and the note says how to read it, from its start. */
function firstParts(columns: string[], raw: Record<string, unknown>, hidden: string[]): { row: Record<string, unknown>; notes: string[] } {
  const row: Record<string, unknown> = {};
  const notes: string[] = [];
  let room = ANSWER_CHARS - columns.length * 40;
  const long: string[] = [];
  for (const column of columns) {
    if (hidden.includes(column)) { row[column] = "[private]"; continue; }
    const value = raw[column];
    const whole = typeof value === "string" ? value : value && typeof value === "object" && !(value instanceof Date) && !Buffer.isBuffer(value) ? JSON.stringify(value) : null;
    if (whole === null || whole.length <= LONG_VALUE_PART_CHARS) { row[column] = plainValue(value); room -= JSON.stringify(row[column] ?? null).length; continue; }
    long.push(column);
  }
  for (const column of long) {
    const value = raw[column];
    const whole = typeof value === "string" ? value : JSON.stringify(value);
    const size = Math.min(LONG_VALUE_PART_CHARS, Math.max(0, room));
    if (size < 1000) {
      row[column] = `[${whole.length} characters, not shown: this record is bigger than one answer]`;
      notes.push(`${column} is ${whole.length} characters long and isn't shown; read it with SUBSTRING(CAST(\`${column}\` AS CHAR), 1, ${LONG_VALUE_PART_CHARS}), and so on to the end`);
      continue;
    }
    // Never half of an emoji; the database counts characters, not halves.
    const part = whole.slice(0, size).replace(/[\uD800-\uDBFF]$/, "");
    const shown = Array.from(part).length;
    row[column] = scrubText(part);
    room -= JSON.stringify(row[column]).length;
    notes.push(`${column} is ${whole.length} characters long and only its start is shown; read on with SUBSTRING(CAST(\`${column}\` AS CHAR), ${shown + 1}, ${LONG_VALUE_PART_CHARS}), and so on to the end`);
  }
  // In the order of the columns, as before.
  return { row: Object.fromEntries(columns.map((column) => [column, row[column]])), notes };
}

export type LookupAnswer = {
  columns: string[];
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  /** Set when not every row fitted in one answer. */
  more?: string;
  hiddenColumns?: string[];
};

/** The rows as the teammate gets them: private columns hidden, values plain, as many rows as fit in one answer. */
export function shapeAnswer(columns: string[], rawRows: Array<Record<string, unknown>>, stoppedEarly = false): LookupAnswer {
  const hidden = columns.filter((column) => PRIVATE_COLUMN.test(column));
  const rows: Array<Record<string, unknown>> = [];
  let size = 0;
  let cut = false;
  let parts: string[] = [];
  for (const raw of rawRows) {
    let row: Record<string, unknown> = {};
    for (const column of columns) row[column] = hidden.includes(column) ? "[private]" : plainValue(raw[column]);
    let length = JSON.stringify(row).length + 1;
    if (length > ANSWER_CHARS && rows.length === 0) {
      const first = firstParts(columns, raw, hidden);
      row = first.row;
      parts = first.notes;
      length = JSON.stringify(row).length + 1;
    }
    if (size + length > ANSWER_CHARS && rows.length > 0) { cut = true; break; }
    rows.push(row);
    size += length;
  }
  const answer: LookupAnswer = { columns, rows, rowCount: stoppedEarly ? rows.length : rawRows.length };
  if (cut || stoppedEarly) {
    answer.more = `${rows.length} rows fit in this answer${stoppedEarly ? " (the result is bigger than that)" : ` out of ${rawRows.length}`}. `
      + "For the rest, pick fewer columns, count or total with COUNT/SUM/GROUP BY, or page with ORDER BY … LIMIT … OFFSET.";
  }
  if (parts.length) answer.more = [`The first record is bigger than one answer: ${parts.join("; ")}.`, ...(answer.more ? [answer.more] : [])].join(" ");
  if (hidden.length) answer.hiddenColumns = hidden;
  return answer;
}

export type LookupResult = { ok: true; answer: LookupAnswer } | { ok: false; error: string };

/** Runs one checked statement in a read-only transaction that is rolled back, with a time limit. */
export async function runReadOnlyLookup(pool: Pool, input: unknown): Promise<LookupResult> {
  const check = checkReadOnlySql(input);
  if (!check.ok) return { ok: false, error: check.reason };
  let connection: PoolConnection | null = null;
  let broken = false;
  try {
    connection = await pool.getConnection();
    const [limitRows] = await connection.query("SELECT @@SESSION.max_execution_time AS ms") as unknown as [Array<{ ms: number }>];
    const previousMs = Number(limitRows?.[0]?.ms ?? 0) || 0;
    await connection.query(`SET SESSION max_execution_time = ${LOOKUP_SECONDS * 1000}`);
    const core = (connection as unknown as { connection: { query: (options: { sql: string; timeout: number }) => any } }).connection;
    let rawRows: Array<Record<string, unknown>> = [];
    let columns: string[] = [];
    let stoppedEarly = false;
    const readAll = () => new Promise<void>((resolve, reject) => {
      rawRows = []; columns = []; stoppedEarly = false;
      let size = 0;
      const query = core.query({ sql: check.sql, timeout: (LOOKUP_SECONDS + 5) * 1000 });
      query.on("fields", (fields: Array<{ name: string }> | undefined) => { if (fields && !columns.length) columns = fields.map((field) => field.name); });
      query.on("result", (row: Record<string, unknown>) => {
        if (stoppedEarly) return;
        rawRows.push(row);
        size += JSON.stringify(row, (_key, value) => typeof value === "bigint" ? value.toString() : value).length;
        // Keeps the server's memory safe on a huge result: stop reading once well past what one answer can carry.
        if (size > ANSWER_CHARS * 2) { stoppedEarly = true; resolve(); }
      });
      query.on("error", reject);
      query.on("end", () => resolve());
    });
    // A snapshot read that can't write (TiDB), always rolled back. No other kind of transaction, ever (owner, 2026-12-27:
    // "No fallback"): if the snapshot can't start, the lookup stops. The database user itself can only SELECT
    // (./lookupDatabase checks its grants); this and checkReadOnlySql are extra layers on top.
    try { await connection.query(SNAPSHOT_START); }
    catch { broken = true; return { ok: false, error: "The read-only snapshot couldn't be started, so the lookup was stopped." }; }
    await readAll();
    if (stoppedEarly) {
      broken = true; // the rest of the result is still coming: drop this connection rather than reuse it
      return { ok: true, answer: shapeAnswer(columns, rawRows, true) };
    }
    try {
      await connection.query("ROLLBACK");
      await connection.query(`SET SESSION max_execution_time = ${previousMs}`);
    } catch { broken = true; }
    if (!columns.length && rawRows.length) columns = Object.keys(rawRows[0]);
    return { ok: true, answer: shapeAnswer(columns, rawRows) };
  } catch (error) {
    broken = true;
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: /max_execution_time|maximum statement execution time|timeout|Query execution was interrupted/i.test(message)
      ? `The lookup took longer than ${LOOKUP_SECONDS} seconds and was stopped. Narrow it (a date range, a WHERE on an indexed column such as id or phone) and try again.`
      : `The database said: ${message.slice(0, 500)}` };
  } finally {
    if (connection) {
      if (broken) { try { connection.destroy(); } catch { /* already gone */ } }
      else connection.release();
    }
  }
}
