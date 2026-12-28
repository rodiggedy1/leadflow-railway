/**
 * The look_up_data tool's own database connection (owner-approved 2026-12-27: "Build the dedicated read-only database
 * architecture exactly as proposed"). It never touches the app's connection (../db): it has its own credentials, a
 * database user that can only SELECT, set in LOOKUP_DATABASE_URL, and its own pool of at most 3 connections.
 *
 * No fallback, under any circumstances: if LOOKUP_DATABASE_URL is missing, can't be read, names a root user, is the same
 * login as DATABASE_URL, or its user can do anything but SELECT (checked with SHOW GRANTS before the first lookup and
 * every 10 minutes), the tool is off and nothing runs. Credential values are never logged or returned.
 */
import mysql from "mysql2/promise";
import type { Pool } from "mysql2/promise";
import { LOOKUP_SECONDS } from "./dataLookup";

export const LOOKUP_ENV = "LOOKUP_DATABASE_URL";
export const LOOKUP_CONNECTIONS = 3;
const GRANTS_RECHECK_MS = 10 * 60_000;
const SYSTEM_SCHEMAS = new Set(["mysql", "information_schema", "performance_schema", "metrics_schema", "sys"]);

/** Whether the tool should be offered at all: the setting exists (whether it is usable is checked when a lookup runs). */
export function lookupConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env[LOOKUP_ENV]?.trim());
}

/** Why the setting can't be used, or null if it can. Never includes the setting's value. */
export function lookupUrlProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env[LOOKUP_ENV]?.trim();
  if (!raw) return `${LOOKUP_ENV} isn't set.`;
  let url: URL;
  try { url = new URL(raw); } catch { return `${LOOKUP_ENV} isn't a valid connection address.`; }
  if (url.protocol !== "mysql:") return `${LOOKUP_ENV} must start with mysql://.`;
  const user = decodeURIComponent(url.username).toLowerCase();
  if (!user) return `${LOOKUP_ENV} has no user name.`;
  // TiDB Cloud's root user is "<prefix>.root"; a self-hosted one is "root".
  if (user === "root" || user.endsWith(".root")) return `${LOOKUP_ENV} uses a root user; it must be the read-only lookup user.`;
  const main = env.DATABASE_URL?.trim();
  if (main) {
    if (main === raw) return `${LOOKUP_ENV} is the same as the app's database login; it must be the read-only lookup user.`;
    try {
      if (decodeURIComponent(new URL(main).username).toLowerCase() === user) return `${LOOKUP_ENV} uses the app's database user; it must be the read-only lookup user.`;
    } catch { /* the app's own setting is the app's business */ }
  }
  return null;
}

/**
 * Whether SHOW GRANTS proves a SELECT-only user: every line is USAGE on *.*, or SELECT on one database or one table
 * of a non-system database, with no GRANT OPTION and no roles. Returns the reason it doesn't, or null.
 */
export function grantsProblem(lines: string[]): string | null {
  if (!lines.length) return "The lookup user's permissions couldn't be read.";
  let selects = 0;
  for (const line of lines) {
    const text = line.trim();
    if (/WITH\s+GRANT\s+OPTION/i.test(text)) return "The lookup user can grant permissions; it must only read.";
    if (/^GRANT\s+USAGE\s+ON\s+\*\.\*\s+TO\s/i.test(text)) continue;
    const select = text.match(/^GRANT\s+SELECT\s+ON\s+(`[^`]+`|[\w$]+)\.(`[^`]+`|[\w$]+|\*)\s+TO\s/i);
    if (!select) return "The lookup user has a permission other than reading.";
    const schema = select[1].replace(/`/g, "").toLowerCase();
    if (schema === "*" || SYSTEM_SCHEMAS.has(schema)) return "The lookup user can read the database's own system tables.";
    selects++;
  }
  return selects ? null : "The lookup user can't read any table.";
}

let pool: Pool | null = null;
let poolFor: string | null = null;
let grantsOkAt: number | null = null;

/**
 * The lookup pool, or why there isn't one. Only LOOKUP_DATABASE_URL is used; nothing here reads or changes the app's
 * pool. Tests pass `create` and `env`.
 */
export async function lookupPool(options: { env?: NodeJS.ProcessEnv; nowMs?: number; create?: (uri: string) => Pool } = {}): Promise<{ pool: Pool } | { problem: string }> {
  const env = options.env ?? process.env;
  const nowMs = options.nowMs ?? Date.now();
  const problem = lookupUrlProblem(env);
  if (problem) { await closeLookupPool(); return { problem }; }
  const uri = env[LOOKUP_ENV]!.trim();
  if (!pool || poolFor !== uri) {
    await closeLookupPool();
    pool = (options.create ?? createLookupPool)(uri);
    poolFor = uri;
    grantsOkAt = null;
  }
  if (grantsOkAt === null || nowMs - grantsOkAt > GRANTS_RECHECK_MS) {
    let lines: string[] = [];
    try {
      const [rows] = await pool.query("SHOW GRANTS");
      lines = (rows as Array<Record<string, unknown>>).map((row) => String(Object.values(row)[0] ?? ""));
    } catch (error) {
      return { problem: `The lookup database couldn't be reached (${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}).` };
    }
    const bad = grantsProblem(lines);
    if (bad) {
      console.warn(`[lookup] look_up_data is off: ${bad}`);
      await closeLookupPool();
      return { problem: `${bad} The lookup is off until the owner fixes it.` };
    }
    grantsOkAt = nowMs;
  }
  return { pool };
}

export function createLookupPool(uri: string): Pool {
  return mysql.createPool({
    uri,
    connectionLimit: LOOKUP_CONNECTIONS,
    maxIdle: LOOKUP_CONNECTIONS,
    idleTimeout: 60_000,
    waitForConnections: true,
    // A few lookups can wait for a free connection; more than that are refused at once instead of piling up.
    queueLimit: 10,
    connectTimeout: 10_000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10_000,
    multipleStatements: false,
    // Every query also carries the 20-second limit (runReadOnlyLookup sets max_execution_time on its connection).
    connectAttributes: { program_name: "leadflow-lookup" },
  } as mysql.PoolOptions);
}

export async function closeLookupPool(): Promise<void> {
  const old = pool;
  pool = null; poolFor = null; grantsOkAt = null;
  if (old) await old.end().catch(() => {});
}

/** For the tool's answer when there's no pool. */
export const LOOKUP_OFF = `The data lookup isn't set up (it needs its own read-only database user). Use the other tools; each lookup is limited to ${LOOKUP_SECONDS} seconds once it is on.`;
