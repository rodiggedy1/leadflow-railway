// Instinct Memory tables (owner-approved Step 2): migrations 0088 and 0089 only create two new tables.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dir = "server/versioned-migrations";
const manifest = JSON.parse(readFileSync(`${dir}/manifest.json`, "utf8"));

describe.each([
  ["0088_create_instinct_memory_records", "instinct_memory_records"],
  ["0089_create_instinct_memory_progress", "instinct_memory_progress"],
])("%s", (id, table) => {
  const entry = manifest.migrations.find((m: { id: string }) => m.id === id);
  it("is in the manifest after 0087, with the right checksum", () => {
    const ids = manifest.migrations.map((m: { id: string }) => m.id);
    expect(ids.indexOf(id)).toBeGreaterThan(ids.indexOf("0087_create_lead_followup_texts"));
    const sqlText = readFileSync(`${dir}/${entry.sqlFile}`, "utf8");
    expect(entry).toMatchObject({ mode: "create-table", replayMode: "verified-idempotent", sha256: createHash("sha256").update(sqlText).digest("hex") });
  });
  it("only creates its own new table (no change to any existing table)", () => {
    const sqlText = readFileSync(`${dir}/${entry.sqlFile}`, "utf8");
    const body = sqlText.split("\n").filter(line => !line.trim().startsWith("--")).join("\n");
    expect(body).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS \`?${table}\`?`));
    expect(body).not.toMatch(/\b(ALTER|DROP|INSERT|UPDATE|DELETE|RENAME|TRUNCATE)\b/i);
    expect(body.match(/CREATE TABLE/g)).toHaveLength(1);
  });
  it("the postconditions list exactly the columns the SQL creates", () => {
    const sqlText = readFileSync(`${dir}/${entry.sqlFile}`, "utf8");
    const body = sqlText.split("\n").filter(line => !line.trim().startsWith("--")).join("\n");
    const post = JSON.parse(readFileSync(`${dir}/${entry.postconditionsFile}`, "utf8"));
    expect(post.table).toBe(table);
    const columns = Array.from(body.matchAll(/^\s+`?(\w+)`? (?:BIGINT|INT|SMALLINT|VARCHAR|TEXT|MEDIUMTEXT)/gim)).map(m => m[1]);
    expect(columns).toEqual(post.columns.map((c: { name: string }) => c.name));
  });
});
