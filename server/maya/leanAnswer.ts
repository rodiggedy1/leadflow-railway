/**
 * Lean tool answers (owner-approved 2026-12-29, AI cost change 2): the same data in fewer characters. Nothing is left out:
 * - a list of records is written as a table, its field names once ({ columns, rows }) instead of on every record;
 * - saved details that are JSON inside text are written as plain JSON, without the escaping;
 * - an answer that is exactly one already read in this request points to it instead of being repeated.
 * Only how the answer is written for the AI: the tools, their results and everything LeadFlow saves are unchanged.
 */
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const isRecord = (value: Json | undefined): value is { [key: string]: Json } => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** How the tables are read; part of the teammates' shared instructions (./live). */
export const TABLE_ANSWERS_NOTE = "Lists in tool results are written as tables to keep them short: {\"columns\": [field names], \"rows\": [[values], ...]}. Each row is one record, its values in the order of columns; null means the record has no value there. Where these instructions name a field of a list (for example role, content or senderName in originalConversation), find it by its column.";

/** JSON kept inside a text, as JSON, when it can be read back to exactly the same text. */
function openText(value: string): Json {
  if (value.length < 40 || !/^[[{]/.test(value)) return value;
  try {
    const parsed = JSON.parse(value) as Json;
    return parsed !== null && typeof parsed === "object" && JSON.stringify(parsed) === value ? parsed : value;
  } catch { return value; }
}

function lean(input: Json): Json {
  const value = typeof input === "string" ? openText(input) : input;
  if (Array.isArray(value)) {
    const items = value.map(lean);
    if (items.length < 2 || !value.every(isRecord)) return items;
    // From the records as they were (their values already lean), so a list is a table only when that is shorter.
    const records = items as Array<{ [key: string]: Json }>;
    const columns = Array.from(new Set(records.flatMap((record) => Object.keys(record))));
    if (!columns.length) return items;
    const table: Json = { columns, rows: records.map((record) => columns.map((column) => record[column] ?? null)) };
    return JSON.stringify(table).length < JSON.stringify(items).length ? table : items;
  }
  if (!isRecord(value)) return value;
  const { columns, rows } = value;
  // look_up_data's own answer already names its columns.
  const named = Array.isArray(columns) && columns.every((column) => typeof column === "string") && Array.isArray(rows) && rows.length > 0 && rows.every(isRecord)
    && (rows as Array<{ [key: string]: Json }>).every((row) => Object.keys(row).length === new Set(columns as string[]).size && (columns as string[]).every((column) => column in row));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    named && key === "rows" ? (rows as Array<{ [key: string]: Json }>).map((row) => (columns as string[]).map((column) => lean(row[column]!))) : lean(item)]));
}

/** A tool's answer as the AI reads it. Anything unexpected: written as it always was. */
export function leanAnswer(output: unknown): string {
  const plain = JSON.stringify(output ?? null);
  try {
    const short = JSON.stringify(lean(JSON.parse(plain) as Json));
    return short.length < plain.length ? short : plain;
  } catch { return plain; }
}

/** Shorter answers are simply repeated. */
export const SAME_ANSWER_MIN_CHARS = 600;
export const sameAnswerNote = (tool: string) => JSON.stringify({ sameAnswer: `Exactly the same answer as your earlier ${tool} call in this request, still above; nothing has changed since.` });
