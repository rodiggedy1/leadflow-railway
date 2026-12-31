/**
 * investigate_customer (AI cost Phase 2, owner-approved 2026-12-31): one lookup for everything about one customer, in place
 * of the usual three to five separate ones (each one more AI call). It runs the teammate's own lookups at the same time,
 * through the same runner (the board's access rules and every answer as each lookup gives it), and returns them by topic.
 * Nothing is left out of an answer and every lookup stays a tool of its own: this only saves the round trips.
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { MayaToolResult, MayaToolRunner } from "./chat";

export const INVESTIGATE_CUSTOMER = "investigate_customer";

/** Each topic, and the lookup that answers it. `named`: it searches by the customer's name, so it runs once that is known. */
const TOPICS = {
  records: { tool: "read_customer", about: "contact, the whole text conversation, bookings, visits, customer card, today's live status, open tasks, the quote in progress and the salesperson's memory (read_customer)" },
  tasks: { tool: "open_tasks", about: "their open tasks with ids and checklist items (open_tasks)" },
  notes: { tool: "booking_notes", about: "office notes and appointment note history (booking_notes)" },
  calls: { tool: "calls_list", about: "calls with their number (calls_list)" },
  board: { tool: "board_history", about: "what was said about them on the board (board_history)", named: true },
  visits: { tool: "upcoming_visits", about: "upcoming cleanings with booking ids (upcoming_visits)" },
  invoices: { tool: "invoices_list", about: "their invoices (invoices_list)" },
  emails: { tool: "emails_list", about: "email threads with them (emails_list)", named: true },
  photos: { tool: "cleaning_photos", about: "photos of their last cleaning (cleaning_photos)" },
} as const;
type Topic = keyof typeof TOPICS;
const ALL = Object.keys(TOPICS) as Topic[];
/** Left out: the topics most cards need. Every other one is there when asked for. */
export const DEFAULT_TOPICS: readonly Topic[] = ["records", "tasks", "notes", "calls", "board"];

export const INVESTIGATE_CUSTOMER_TOOL: Anthropic.Tool = {
  name: INVESTIGATE_CUSTOMER,
  description: `Everything about one customer in one lookup, by topic: ${ALL.map((topic) => `${topic}: ${TOPICS[topic].about}`).join("; ")}. Left out, topics is ${DEFAULT_TOPICS.join(", ")}. Each answer is exactly what that lookup gives; use the lookups themselves for anything else (another period, a different search). Use it in place of several separate lookups.`,
  input_schema: { type: "object", properties: {
    phone: { type: "string", description: "The customer's phone number." },
    since: { type: "string", description: "Optional: from this day on, YYYY-MM-DD New York time (the conversation, calls and board history). Left out: each lookup's own default." },
    topics: { type: "array", items: { type: "string", enum: ALL }, description: `Optional: which topics (left out: ${DEFAULT_TOPICS.join(", ")}).` },
  }, required: ["phone"] },
};

/** The lookup's input for a topic. */
function inputFor(topic: Topic, phone: string, since: string | null, name: string | null): Record<string, unknown> | null {
  switch (topic) {
    case "records": return { phone, ...(since ? { since } : {}) };
    case "tasks": case "notes": case "visits": case "photos": return { phone };
    case "calls": return { phone, ...(since ? { from: since } : {}) };
    case "invoices": return { search: phone };
    case "board": return { query: name ? `${name} ${phone}` : phone, ...(since ? { from: since } : {}) };
    case "emails": return name ? { search: name } : null;
  }
}

/** The customer's name, from the records answer. */
function nameFrom(records: unknown): string | null {
  const name = records && typeof records === "object" ? (records as { customerName?: unknown }).customerName : null;
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

export async function investigateCustomer(input: Record<string, unknown>, run: MayaToolRunner): Promise<MayaToolResult> {
  const phone = typeof input.phone === "string" ? input.phone.trim() : "";
  if (!phone) return { output: { error: "Give the customer's phone number." } };
  const since = typeof input.since === "string" && input.since.trim() ? input.since.trim() : null;
  if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since)) return { output: { error: "Give since as YYYY-MM-DD." } };
  const asked = Array.isArray(input.topics) ? input.topics.map(String) : [];
  const unknown = asked.filter((topic) => !(topic in TOPICS));
  if (unknown.length) return { output: { error: `Unknown topic: ${unknown.join(", ")}. The topics are ${ALL.join(", ")}.` } };
  // Records come first in the answer (and give the name for the searches by name).
  const topics = (asked.length ? ALL.filter((topic) => asked.includes(topic)) : [...DEFAULT_TOPICS]);
  const named = topics.some((topic) => "named" in TOPICS[topic]);
  if (named && !topics.includes("records")) topics.unshift("records");
  const answers: Partial<Record<Topic, unknown>> = {};
  const one = async (topic: Topic, name: string | null) => {
    const lookupInput = inputFor(topic, phone, since, name);
    if (!lookupInput) { answers[topic] = { note: "No name is on record for this number to search by." }; return; }
    try { answers[topic] = (await run(TOPICS[topic].tool, lookupInput)).output; } catch (error) {
      answers[topic] = { error: error instanceof Error ? error.message : String(error) };
    }
  };
  await Promise.all(topics.filter((topic) => !("named" in TOPICS[topic])).map((topic) => one(topic, null)));
  const name = nameFrom(answers.records);
  await Promise.all(topics.filter((topic) => "named" in TOPICS[topic]).map((topic) => one(topic, name)));
  const ordered: Record<string, unknown> = {};
  for (const topic of topics) ordered[topic] = answers[topic];
  return { output: { phone, ...(name ? { customerName: name } : {}), ...(since ? { since } : {}), ...ordered } };
}
