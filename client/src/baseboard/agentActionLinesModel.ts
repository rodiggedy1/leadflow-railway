/**
 * Under an AI teammate's message (owner-approved 2026-12-23): one line per thing they actually did ("Texted Dana Whitfield",
 * "Set a reminder"), read from the actions saved on the message (`mayaActions`), worded as the done receipt words them
 * (./doneReceiptModel). Texts, emails and portal answers also show the exact words sent, in a quote: the full text when
 * the record has it (`sent`), else the start the summary kept. Display only.
 */
import { actionStep, type SavedAction } from "./doneReceiptModel";
import type { FoldInfo } from "./CardFold";

export type ActionLine = {
  text: string;
  /** Something that didn't work: shown so, never hidden. */
  failed: boolean;
  /** A short detail after the line (a reminder's words, what was asked). */
  detail: string | null;
  /** The exact words sent (texts, emails, portal answers), for the quote box. */
  quote: string | null;
};

const SENT_TOOLS = new Set(["text_customer", "email_customer", "text_team", "reply_in_portal", "reply_by_email"]);
const MAX_LINES = 8;

const unquote = (value: string | null | undefined) => (value ?? "").replace(/^[“"]|[”"]$/g, "").trim();

/** The saved actions on a message's metadata (none when it has no record, or it can't be read). */
export function savedActions(metadata: unknown): SavedAction[] {
  let parsed: unknown = metadata;
  if (typeof metadata === "string") {
    try { parsed = JSON.parse(metadata); } catch { return []; }
  }
  const list = parsed && typeof parsed === "object" ? (parsed as { mayaActions?: unknown }).mayaActions : null;
  return Array.isArray(list) ? list.filter((item): item is SavedAction => Boolean(item) && typeof item === "object"
    && typeof (item as SavedAction).tool === "string" && typeof (item as SavedAction).summary === "string") : [];
}

/** `fullNotes` (threads only, owner-approved 2026-12-27): a note shows in full when the record kept all of it; the thread
 *  cuts it at a whole word with Show. The board (no option) is unchanged. */
export function actionLines(metadata: unknown, options: { fullNotes?: boolean } = {}): ActionLine[] {
  const lines: ActionLine[] = [];
  for (const action of savedActions(metadata)) {
    const step = actionStep(action);
    if (!step) continue;
    const failed = step.kind === "you" && !action.ok;
    const sent = SENT_TOOLS.has(action.tool) && action.ok;
    const fullText = typeof action.sent === "string" && action.sent.trim() ? action.sent.trim() : null;
    const quote = sent ? fullText ?? (unquote(step.detail) || null) : null;
    const fullNote = options.fullNotes && action.tool === "add_note" && action.ok ? fullText : null;
    const line: ActionLine = { text: step.text, failed, detail: sent ? null : fullNote ?? (unquote(step.detail) || null), quote };
    const last = lines[lines.length - 1];
    if (last && last.text === line.text && last.detail === line.detail && last.quote === line.quote) continue;
    lines.push(line);
  }
  return lines.slice(0, MAX_LINES);
}

/** Things that change something or reach someone (not lookups). */
const DOING_TOOLS = new Set([...Array.from(SENT_TOOLS), "add_note", "set_reminder", "send_payment_link", "get_eta", "call_person", "change_booking",
  "book_cleaning", "update_customer_details", "complete_task", "ask_teammate"]);

function metaField(metadata: unknown, key: "requestAt" | "doneTitle"): unknown {
  let parsed: unknown = metadata;
  if (typeof metadata === "string") { try { parsed = JSON.parse(metadata); } catch { return null; } }
  return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>)[key] : null;
}
function requestAt(metadata: unknown): number | null {
  const value = metaField(metadata, "requestAt");
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * The green "done" line under an AI teammate's chat reply (owner-approved 2026-12-23, like the demo's "Shout-out delivered"):
 * only when they did something (not only looked things up), everything worked and nothing is left for a person or a
 * reminder. Headline: what they did; small: who and how long since they were asked. Display only.
 */
export function chatWrapUp(metadata: unknown, author: string, repliedAt: number | null): FoldInfo | null {
  const doing: string[] = [];
  for (const action of savedActions(metadata)) {
    const step = actionStep(action);
    if (!step) continue;
    if (step.kind === "you" || step.kind === "wait") return null;
    if (action.ok && DOING_TOOLS.has(action.tool) && !doing.includes(step.text)) doing.push(step.text);
  }
  if (!doing.length) return null;
  // Their own short outcome ("Michael nudged to sign") when they wrote one; else what they did.
  const title = metaField(metadata, "doneTitle");
  const summary = typeof title === "string" && title.trim() ? title.trim() : doing.length > 1 ? `${doing[0]} and ${doing.length - 1} more` : doing[0]!;
  return { state: "handled", summary, team: [author], startedAt: requestAt(metadata), doneAt: repliedAt, note: "" };
}
