import { createHash } from "crypto";
import { readFile } from "fs/promises";
import path from "path";
import type {
  DatabaseColumn,
  DatabaseIndex,
  LedgerRow,
  ManagedMigration,
  ManagedMigrationManifest,
  MigrationDb,
  MigrationState,
  PostconditionResult,
  TablePostconditions,
} from "./contracts.js";
import { evaluatePostconditions } from "./postconditions.js";

const LEDGER_TABLE = "app_versioned_migration_ledger";
const LOCK_NAME = "leadflow:versioned-migrations";

export class ManagedMigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManagedMigrationError";
  }
}

export interface RunnerDependencies {
  db: MigrationDb;
  migrationsDirectory: string;
  logger?: Pick<Console, "info" | "error">;
  lockTimeoutSeconds?: number;
}

export interface MigrationRunResult {
  id: string;
  outcome: "applied" | "recovered" | "skipped";
}

function asRows<T>(result: unknown): T[] {
  if (Array.isArray(result) && Array.isArray(result[0])) return result[0] as T[];
  return result as T[];
}

function splitStatements(sql: string): string[] {
  return sql
    .split(/^\s*-->\s*statement-breakpoint\s*$/m)
    .map(statement => statement.trim())
    .filter(Boolean);
}

function validateManifest(manifest: ManagedMigrationManifest): void {
  if (manifest.format !== 1 || !Array.isArray(manifest.migrations)) {
    throw new ManagedMigrationError("Invalid managed migration manifest format");
  }
  const ids = new Set<string>();
  for (const migration of manifest.migrations) {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(migration.id)) {
      throw new ManagedMigrationError(`Invalid migration id ${migration.id}`);
    }
    if (ids.has(migration.id)) throw new ManagedMigrationError(`Duplicate migration id ${migration.id}`);
    if (!/^[a-f0-9]{64}$/.test(migration.sha256)) {
      throw new ManagedMigrationError(`Invalid SHA-256 for ${migration.id}`);
    }
    if (migration.replayMode !== "verified-idempotent") {
      throw new ManagedMigrationError(`Unsupported replay mode for ${migration.id}`);
    }
    if (
      migration.mode
      && migration.mode !== "create-table"
      && migration.mode !== "additive-columns-existing-table"
      && migration.mode !== "owned-schedule-existing-table-schema"
      && migration.mode !== "additive-indexes-existing-table"
    ) {
      throw new ManagedMigrationError(`Unsupported migration mode for ${migration.id}`);
    }
    ids.add(migration.id);
  }
}

async function readManifest(migrationsDirectory: string): Promise<ManagedMigrationManifest> {
  const content = await readFile(path.join(migrationsDirectory, "manifest.json"), "utf8");
  const manifest = JSON.parse(content) as ManagedMigrationManifest;
  validateManifest(manifest);
  return manifest;
}

async function readMigrationFiles(
  migrationsDirectory: string,
  migration: ManagedMigration,
): Promise<{ sql: string; postconditions: TablePostconditions }> {
  const [sql, postconditionContent] = await Promise.all([
    readFile(path.join(migrationsDirectory, migration.sqlFile), "utf8"),
    readFile(path.join(migrationsDirectory, migration.postconditionsFile), "utf8"),
  ]);
  const sha256 = createHash("sha256").update(sql).digest("hex");
  if (sha256 !== migration.sha256) {
    throw new ManagedMigrationError(`Checksum mismatch for ${migration.id}`);
  }
  const postconditions = JSON.parse(postconditionContent) as TablePostconditions;
  if (postconditions.format !== 1 || !postconditions.table) {
    throw new ManagedMigrationError(`Invalid postconditions for ${migration.id}`);
  }
  return { sql, postconditions };
}

async function ensureLedger(db: MigrationDb): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS \`${LEDGER_TABLE}\` (
      \`migration_id\` varchar(255) NOT NULL,
      \`sha256\` char(64) NOT NULL,
      \`state\` varchar(16) NOT NULL,
      \`started_at\` datetime(3) NOT NULL,
      \`applied_at\` datetime(3) NULL,
      \`attempt_count\` int NOT NULL DEFAULT 0,
      \`last_attempt_at\` datetime(3) NOT NULL,
      \`last_error\` text NULL,
      PRIMARY KEY (\`migration_id\`)
    )
  `);
}

async function acquireLock(db: MigrationDb, timeoutSeconds: number): Promise<void> {
  const rows = asRows<{ acquired: number | null }>(
    await db.query("SELECT GET_LOCK(?, ?) AS acquired", [LOCK_NAME, timeoutSeconds]),
  );
  if (rows[0]?.acquired !== 1) {
    throw new ManagedMigrationError("Could not acquire versioned migration advisory lock");
  }
}

async function releaseLock(db: MigrationDb): Promise<void> {
  await db.query("SELECT RELEASE_LOCK(?)", [LOCK_NAME]);
}

async function getLedgerRow(db: MigrationDb, id: string): Promise<LedgerRow | undefined> {
  const rows = asRows<{
    migration_id: string;
    sha256: string;
    state: MigrationState;
    attempt_count: number;
  }>(
    await db.query(
      `SELECT migration_id, sha256, state, attempt_count FROM \`${LEDGER_TABLE}\` WHERE migration_id = ?`,
      [id],
    ),
  );
  const row = rows[0];
  return row
    ? { migrationId: row.migration_id, sha256: row.sha256, state: row.state, attemptCount: row.attempt_count }
    : undefined;
}

async function markStarted(db: MigrationDb, migration: ManagedMigration): Promise<void> {
  await db.query(
    `INSERT INTO \`${LEDGER_TABLE}\`
      (migration_id, sha256, state, started_at, attempt_count, last_attempt_at, last_error)
     VALUES (?, ?, 'started', CURRENT_TIMESTAMP(3), 1, CURRENT_TIMESTAMP(3), NULL)
     ON DUPLICATE KEY UPDATE
       sha256 = VALUES(sha256),
       state = 'started',
       attempt_count = attempt_count + 1,
       last_attempt_at = CURRENT_TIMESTAMP(3),
       last_error = NULL`,
    [migration.id, migration.sha256],
  );
}

async function markApplied(db: MigrationDb, migration: ManagedMigration): Promise<void> {
  await db.query(
    `UPDATE \`${LEDGER_TABLE}\`
        SET state = 'applied', applied_at = CURRENT_TIMESTAMP(3),
            last_attempt_at = CURRENT_TIMESTAMP(3), last_error = NULL
      WHERE migration_id = ? AND sha256 = ?`,
    [migration.id, migration.sha256],
  );
}

async function markFailed(db: MigrationDb, migration: ManagedMigration, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  await db.query(
    `UPDATE \`${LEDGER_TABLE}\`
        SET state = 'failed', last_attempt_at = CURRENT_TIMESTAMP(3), last_error = ?
      WHERE migration_id = ? AND sha256 = ?`,
    [message.slice(0, 4000), migration.id, migration.sha256],
  );
}

async function verifyPostconditions(db: MigrationDb, expected: TablePostconditions): Promise<PostconditionResult> {
  const tableRows = asRows<{ table_name: string }>(
    await db.query(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = DATABASE() AND table_name = ?`,
      [expected.table],
    ),
  );
  if (!tableRows.length) return evaluatePostconditions(expected, false, [], []);

  const [columnsResult, indexesResult] = await Promise.all([
    db.query(
      `SELECT column_name, column_type, is_nullable, extra, column_default
         FROM information_schema.columns
        WHERE table_schema = DATABASE() AND table_name = ?
        ORDER BY ordinal_position`,
      [expected.table],
    ),
    db.query(
      `SELECT index_name, non_unique, seq_in_index, column_name
         FROM information_schema.statistics
        WHERE table_schema = DATABASE() AND table_name = ?
        ORDER BY index_name, seq_in_index`,
      [expected.table],
    ),
  ]);
  const columns = asRows<{
    column_name: string;
    column_type: string;
    is_nullable: string;
    extra: string;
    column_default: string | null;
  }>(columnsResult).map<DatabaseColumn>(row => ({
    name: row.column_name,
    columnType: row.column_type,
    nullable: row.is_nullable.toUpperCase() === "YES",
    autoIncrement: row.extra.toLowerCase().includes("auto_increment"),
    default: row.column_default,
  }));
  const rawIndexes = asRows<{
    index_name: string;
    non_unique: number | string;
    seq_in_index: number;
    column_name: string;
  }>(indexesResult);
  const indexMap = new Map<string, DatabaseIndex>();
  for (const row of rawIndexes) {
    const current = indexMap.get(row.index_name) ?? {
      name: row.index_name,
      unique: Number(row.non_unique) === 0,
      columns: [],
    };
    current.columns[row.seq_in_index - 1] = row.column_name;
    indexMap.set(row.index_name, current);
  }
  return evaluatePostconditions(expected, true, columns, [...indexMap.values()]);
}

async function executeMigrationSql(db: MigrationDb, sql: string): Promise<void> {
  for (const statement of splitStatements(sql)) await db.query(statement);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Keep additive-columns-existing-table intentionally narrow: every statement
 * must add exactly one declared column to the declared table with the
 * idempotent ADD COLUMN IF NOT EXISTS form. The postcondition contract then
 * validates the real column semantics after execution.
 */
function validateAdditiveColumnsSql(sql: string, postconditions: TablePostconditions): void {
  if (!postconditions.columns.length) {
    throw new ManagedMigrationError("additive-columns-existing-table requires at least one declared column");
  }

  const statements = splitStatements(sql);
  if (statements.length !== postconditions.columns.length) {
    throw new ManagedMigrationError("additive-columns-existing-table requires exactly one ADD COLUMN statement per declared column");
  }

  const expectedColumns = new Set(postconditions.columns.map(column => column.name));
  const seenColumns = new Set<string>();
  const statementPattern = new RegExp(
    "^ALTER\\s+TABLE\\s+`" + escapeRegExp(postconditions.table) + "`\\s+ADD\\s+COLUMN\\s+IF\\s+NOT\\s+EXISTS\\s+`([A-Za-z0-9_]+)`\\s+",
    "i",
  );

  for (const statement of statements) {
    const match = statement.match(statementPattern);
    if (!match || /,\s*(?:ADD|DROP|MODIFY|CHANGE|RENAME)\b/i.test(statement) || /\b(?:DROP|MODIFY|CHANGE|RENAME)\s+(?:COLUMN|INDEX|KEY|CONSTRAINT)\b/i.test(statement)) {
      throw new ManagedMigrationError(
        `additive-columns-existing-table only permits single ALTER TABLE ADD COLUMN IF NOT EXISTS statements for ${postconditions.table}`,
      );
    }
    const columnName = match[1];
    if (!expectedColumns.has(columnName) || seenColumns.has(columnName)) {
      throw new ManagedMigrationError(`Unexpected additive column statement for ${columnName}`);
    }
    seenColumns.add(columnName);
  }

  if (seenColumns.size !== expectedColumns.size) {
    throw new ManagedMigrationError("Missing additive column statement for a declared postcondition column");
  }
}

/**
 * The owned Schedule cutover changes only declared nullable integer columns and
 * indexes on one already-existing table. Anything else fails before execution.
 */
function validateOwnedScheduleExistingTableSchemaSql(sql: string, postconditions: TablePostconditions): void {
  if (!postconditions.columns.length || !postconditions.indexes.length) {
    throw new ManagedMigrationError("owned-schedule-existing-table-schema requires columns and indexes");
  }
  const columns = new Map(postconditions.columns.map(column => [column.name, column]));
  const indexes = new Map(postconditions.indexes.map(index => [index.name, index]));
  const seenColumns = new Set<string>();
  const seenIndexes = new Set<string>();
  const tableName = escapeRegExp(postconditions.table);
  const addColumn = new RegExp(`^ALTER\\s+TABLE\\s+\`${tableName}\`\\s+ADD\\s+COLUMN\\s+IF\\s+NOT\\s+EXISTS\\s+\`([A-Za-z0-9_]+)\`\\s+int\\s+NULL\\s*;?$`, "i");
  const modifyColumn = new RegExp(`^ALTER\\s+TABLE\\s+\`${tableName}\`\\s+MODIFY\\s+COLUMN\\s+\`([A-Za-z0-9_]+)\`\\s+int\\s+NULL\\s*;?$`, "i");
  const createIndex = new RegExp(`^CREATE\\s+(UNIQUE\\s+)?INDEX\\s+IF\\s+NOT\\s+EXISTS\\s+\`([A-Za-z0-9_]+)\`\\s+ON\\s+\`${tableName}\`\\s*\\((\`[A-Za-z0-9_]+\`(?:\\s*,\\s*\`[A-Za-z0-9_]+\`)*)\\)\\s*;?$`, "i");
  const assertColumn = (name: string) => {
    const expected = columns.get(name);
    if (
      !expected
      || seenColumns.has(name)
      || expected.columnType.toLowerCase() !== "int"
      || !expected.nullable
      || expected.autoIncrement
      || expected.default !== undefined
    ) {
      throw new ManagedMigrationError(`Unexpected owned Schedule column statement for ${name}`);
    }
    seenColumns.add(name);
  };

  for (const statement of splitStatements(sql)) {
    const added = statement.match(addColumn);
    if (added) {
      assertColumn(added[1]);
      continue;
    }
    const modified = statement.match(modifyColumn);
    if (modified) {
      assertColumn(modified[1]);
      continue;
    }
    const index = statement.match(createIndex);
    if (index) {
      const [, uniqueKeyword, indexName, columnsText] = index;
      const expected = indexes.get(indexName);
      const indexColumns = columnsText.split(",").map(column => column.trim().slice(1, -1));
      if (
        !expected
        || seenIndexes.has(indexName)
        || expected.unique !== Boolean(uniqueKeyword)
        || expected.columns.join("\u0000") !== indexColumns.join("\u0000")
      ) {
        throw new ManagedMigrationError(`Unexpected owned Schedule index statement for ${indexName}`);
      }
      seenIndexes.add(indexName);
      continue;
    }
    throw new ManagedMigrationError(
      `owned-schedule-existing-table-schema only permits declared nullable integer ALTERs and indexes for ${postconditions.table}`,
    );
  }
  if (seenColumns.size !== columns.size || seenIndexes.size !== indexes.size) {
    throw new ManagedMigrationError("Missing declared owned Schedule column or index statement");
  }
}

async function failAdditiveMigration(
  db: MigrationDb,
  migration: ManagedMigration,
  message: string,
): Promise<never> {
  const error = new ManagedMigrationError(message);
  await markStarted(db, migration);
  await markFailed(db, migration, error);
  throw error;
}

async function runAdditiveColumnsExistingTableMigration(
  db: MigrationDb,
  migration: ManagedMigration,
  sql: string,
  postconditions: TablePostconditions,
  existing: LedgerRow | undefined,
  before: Awaited<ReturnType<typeof verifyPostconditions>>,
  logger: Pick<Console, "info" | "error">,
): Promise<MigrationRunResult> {
  // verifyPostconditions reports only declared columns and indexes. That lets
  // this mode ignore unrelated legacy table metadata while preserving strict
  // semantics for every declared migration-owned object.
  const missingColumns = before.differences
    .map(difference => /^missing column (.+)$/.exec(difference)?.[1])
    .filter((name): name is string => Boolean(name));
  const nonMissingDifferences = before.differences.filter(difference => !/^missing column /.test(difference));

  if (!before.tableExists) {
    return failAdditiveMigration(db, migration, `Target table ${postconditions.table} is missing for ${migration.id}`);
  }
  if (nonMissingDifferences.length) {
    return failAdditiveMigration(
      db,
      migration,
      `Existing table for ${migration.id} is divergent: ${nonMissingDifferences.join("; ")}`,
    );
  }
  if (existing?.state === "applied") {
    if (!before.valid) {
      throw new ManagedMigrationError(
        `Applied migration ${migration.id} has schema drift: ${before.differences.join("; ")}`,
      );
    }
    logger.info("migration_skipped", { migrationId: migration.id, reason: "already_applied" });
    return { id: migration.id, outcome: "skipped" };
  }
  if (!missingColumns.length) {
    await markStarted(db, migration);
    await markApplied(db, migration);
    logger.info("migration_recovered", { migrationId: migration.id, reason: "existing_schema_verified" });
    return { id: migration.id, outcome: "recovered" };
  }

  // The declared table already exists and all present declared metadata is exact.
  // Only now may this explicit additive mode execute its constrained DDL.
  validateAdditiveColumnsSql(sql, postconditions);
  await markStarted(db, migration);
  try {
    logger.info("migration_started", { migrationId: migration.id });
    await executeMigrationSql(db, sql);
    const after = await verifyPostconditions(db, postconditions);
    if (!after.valid) {
      throw new ManagedMigrationError(
        `Postconditions failed for ${migration.id}: ${after.differences.join("; ")}`,
      );
    }
    logger.info("migration_postconditions_passed", { migrationId: migration.id });
    await markApplied(db, migration);
    logger.info("migration_applied", { migrationId: migration.id });
    return { id: migration.id, outcome: "applied" };
  } catch (error) {
    await markFailed(db, migration, error);
    logger.error("migration_failed", { migrationId: migration.id, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

async function runOwnedScheduleExistingTableSchemaMigration(
  db: MigrationDb,
  migration: ManagedMigration,
  sql: string,
  postconditions: TablePostconditions,
  existing: LedgerRow | undefined,
  before: Awaited<ReturnType<typeof verifyPostconditions>>,
  logger: Pick<Console, "info" | "error">,
): Promise<MigrationRunResult> {
  if (!before.tableExists) {
    return failAdditiveMigration(db, migration, `Target table ${postconditions.table} is missing for ${migration.id}`);
  }
  if (existing?.state === "applied") {
    if (!before.valid) {
      throw new ManagedMigrationError(`Applied migration ${migration.id} has schema drift: ${before.differences.join("; ")}`);
    }
    logger.info("migration_skipped", { migrationId: migration.id, reason: "already_applied" });
    return { id: migration.id, outcome: "skipped" };
  }
  if (before.valid) {
    await markStarted(db, migration);
    await markApplied(db, migration);
    logger.info("migration_recovered", { migrationId: migration.id, reason: "existing_schema_verified" });
    return { id: migration.id, outcome: "recovered" };
  }

  const permittedDifferences = new Set([
    ...postconditions.columns.flatMap(column => [
      `missing column ${column.name}`,
      `column ${column.name} nullability differs`,
    ]),
    ...postconditions.indexes.map(index => `missing index ${index.name}`),
  ]);
  const unexpected = before.differences.filter(difference => !permittedDifferences.has(difference));
  if (unexpected.length) {
    return failAdditiveMigration(
      db,
      migration,
      `Existing table for ${migration.id} is divergent: ${unexpected.join("; ")}`,
    );
  }

  validateOwnedScheduleExistingTableSchemaSql(sql, postconditions);
  await markStarted(db, migration);
  try {
    logger.info("migration_started", { migrationId: migration.id });
    await executeMigrationSql(db, sql);
    const after = await verifyPostconditions(db, postconditions);
    if (!after.valid) {
      throw new ManagedMigrationError(`Postconditions failed for ${migration.id}: ${after.differences.join("; ")}`);
    }
    logger.info("migration_postconditions_passed", { migrationId: migration.id });
    await markApplied(db, migration);
    logger.info("migration_applied", { migrationId: migration.id });
    return { id: migration.id, outcome: "applied" };
  } catch (error) {
    await markFailed(db, migration, error);
    logger.error("migration_failed", { migrationId: migration.id, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

/**
 * Database cost (owner-approved 2026-12-28): additive-indexes-existing-table adds ordinary (non-unique) indexes to one
 * already-existing table, and nothing else. Every statement must be CREATE INDEX IF NOT EXISTS for exactly one declared
 * index, with exactly the declared columns. No columns, no UNIQUE (a unique index could fail on existing rows), no drops.
 */
function validateAdditiveIndexesSql(sql: string, postconditions: TablePostconditions): void {
  if (postconditions.columns.length || !postconditions.indexes.length || postconditions.indexes.some(index => index.unique || !index.columns.length)) {
    throw new ManagedMigrationError("additive-indexes-existing-table requires only declared non-unique indexes");
  }
  const indexes = new Map(postconditions.indexes.map(index => [index.name, index]));
  const seen = new Set<string>();
  const createIndex = new RegExp(
    `^CREATE\\s+INDEX\\s+IF\\s+NOT\\s+EXISTS\\s+\`([A-Za-z0-9_]+)\`\\s+ON\\s+\`${escapeRegExp(postconditions.table)}\`\\s*\\((\`[A-Za-z0-9_]+\`(?:\\s*,\\s*\`[A-Za-z0-9_]+\`)*)\\)\\s*;?$`,
    "i",
  );
  for (const statement of splitStatements(sql)) {
    const match = statement.match(createIndex);
    const expected = match ? indexes.get(match[1]) : undefined;
    const columns = match ? match[2].split(",").map(column => column.trim().slice(1, -1)) : [];
    if (!match || !expected || seen.has(match[1]) || expected.columns.join("\u0000") !== columns.join("\u0000")) {
      throw new ManagedMigrationError(
        `additive-indexes-existing-table only permits declared CREATE INDEX IF NOT EXISTS statements for ${postconditions.table}`,
      );
    }
    seen.add(match[1]);
  }
  if (seen.size !== indexes.size) throw new ManagedMigrationError("Missing CREATE INDEX statement for a declared index");
}

async function runAdditiveIndexesExistingTableMigration(
  db: MigrationDb,
  migration: ManagedMigration,
  sql: string,
  postconditions: TablePostconditions,
  existing: LedgerRow | undefined,
  before: Awaited<ReturnType<typeof verifyPostconditions>>,
  logger: Pick<Console, "info" | "error">,
): Promise<MigrationRunResult> {
  if (!before.tableExists) {
    return failAdditiveMigration(db, migration, `Target table ${postconditions.table} is missing for ${migration.id}`);
  }
  // Only "missing index" is allowed beforehand: an index with the same name but other columns stops the migration.
  const unexpected = before.differences.filter(difference => !/^missing index /.test(difference));
  if (unexpected.length) {
    return failAdditiveMigration(db, migration, `Existing table for ${migration.id} is divergent: ${unexpected.join("; ")}`);
  }
  if (existing?.state === "applied") {
    if (!before.valid) {
      throw new ManagedMigrationError(`Applied migration ${migration.id} has schema drift: ${before.differences.join("; ")}`);
    }
    logger.info("migration_skipped", { migrationId: migration.id, reason: "already_applied" });
    return { id: migration.id, outcome: "skipped" };
  }
  if (before.valid) {
    await markStarted(db, migration);
    await markApplied(db, migration);
    logger.info("migration_recovered", { migrationId: migration.id, reason: "existing_schema_verified" });
    return { id: migration.id, outcome: "recovered" };
  }

  validateAdditiveIndexesSql(sql, postconditions);
  await markStarted(db, migration);
  try {
    logger.info("migration_started", { migrationId: migration.id });
    await executeMigrationSql(db, sql);
    const after = await verifyPostconditions(db, postconditions);
    if (!after.valid) {
      throw new ManagedMigrationError(`Postconditions failed for ${migration.id}: ${after.differences.join("; ")}`);
    }
    logger.info("migration_postconditions_passed", { migrationId: migration.id });
    await markApplied(db, migration);
    logger.info("migration_applied", { migrationId: migration.id });
    return { id: migration.id, outcome: "applied" };
  } catch (error) {
    await markFailed(db, migration, error);
    logger.error("migration_failed", { migrationId: migration.id, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

async function runOneMigration(
  db: MigrationDb,
  migration: ManagedMigration,
  migrationsDirectory: string,
  logger: Pick<Console, "info" | "error">,
): Promise<MigrationRunResult> {
  const { sql, postconditions } = await readMigrationFiles(migrationsDirectory, migration);
  const existing = await getLedgerRow(db, migration.id);
  if (existing && existing.sha256 !== migration.sha256) {
    throw new ManagedMigrationError(`Immutable checksum mismatch in ledger for ${migration.id}`);
  }

  const before = await verifyPostconditions(db, postconditions);
  if (migration.mode === "additive-columns-existing-table") {
    return runAdditiveColumnsExistingTableMigration(db, migration, sql, postconditions, existing, before, logger);
  }
  if (migration.mode === "owned-schedule-existing-table-schema") {
    return runOwnedScheduleExistingTableSchemaMigration(db, migration, sql, postconditions, existing, before, logger);
  }
  if (migration.mode === "additive-indexes-existing-table") {
    return runAdditiveIndexesExistingTableMigration(db, migration, sql, postconditions, existing, before, logger);
  }
  if (existing?.state === "applied") {
    if (!before.valid) {
      throw new ManagedMigrationError(
        `Applied migration ${migration.id} has schema drift: ${before.differences.join("; ")}`,
      );
    }
    logger.info("migration_skipped", { migrationId: migration.id, reason: "already_applied" });
    return { id: migration.id, outcome: "skipped" };
  }

  if (before.tableExists) {
    if (!before.valid) {
      const error = new ManagedMigrationError(
        `Existing table for ${migration.id} is divergent; refusing CREATE TABLE retry: ${before.differences.join("; ")}`,
      );
      await markStarted(db, migration);
      await markFailed(db, migration, error);
      throw error;
    }
    await markStarted(db, migration);
    await markApplied(db, migration);
    logger.info("migration_recovered", { migrationId: migration.id, reason: "existing_schema_verified" });
    return { id: migration.id, outcome: "recovered" };
  }

  await markStarted(db, migration);
  try {
    logger.info("migration_started", { migrationId: migration.id });
    await executeMigrationSql(db, sql);
    const after = await verifyPostconditions(db, postconditions);
    if (!after.valid) {
      throw new ManagedMigrationError(
        `Postconditions failed for ${migration.id}: ${after.differences.join("; ")}`,
      );
    }
    logger.info("migration_postconditions_passed", { migrationId: migration.id });
    await markApplied(db, migration);
    logger.info("migration_applied", { migrationId: migration.id });
    return { id: migration.id, outcome: "applied" };
  } catch (error) {
    await markFailed(db, migration, error);
    logger.error("migration_failed", { migrationId: migration.id, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

export async function runManagedMigrations(dependencies: RunnerDependencies): Promise<MigrationRunResult[]> {
  const logger = dependencies.logger ?? console;
  const timeoutSeconds = dependencies.lockTimeoutSeconds ?? 30;
  const manifest = await readManifest(dependencies.migrationsDirectory);
  let locked = false;
  try {
    await acquireLock(dependencies.db, timeoutSeconds);
    locked = true;
    logger.info("migration_lock_acquired", { lock: LOCK_NAME });
    await ensureLedger(dependencies.db);
    const results: MigrationRunResult[] = [];
    for (const migration of manifest.migrations) {
      results.push(await runOneMigration(dependencies.db, migration, dependencies.migrationsDirectory, logger));
    }
    return results;
  } finally {
    if (locked) {
      await releaseLock(dependencies.db);
      logger.info("migration_lock_released", { lock: LOCK_NAME });
    }
  }
}
