// Agents asking each other (owner-approved 2026-12-23, server/maya/handoffs.ts): what the screens read from the saved
// messages. An ask in a card's thread ("@Grant can you push the 12:30?") carries `agentHandoff`; the short line on the asked
// teammate's own board carries `agentHandoffNote` and links back to the card. Display only.

export type HandoffChip = { from: string; to: string };
export type HandoffNoteLink = { cardId: number; cardChannel: string; from: string; to: string };

const parse = (metadata: string | null | undefined): Record<string, unknown> | null => {
  if (!metadata || !metadata.includes("agentHandoff")) return null;
  try { const value = JSON.parse(metadata); return value && typeof value === "object" ? value as Record<string, unknown> : null; } catch { return null; }
};
const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;

/** "Felix → Grant" on an ask in a card's thread. */
export function handoffChipFromMetadata(metadata: string | null | undefined): HandoffChip | null {
  const value = parse(metadata)?.agentHandoff as Record<string, unknown> | undefined;
  const from = text(value?.from); const to = text(value?.to);
  return from && to ? { from, to } : null;
}

/** The line on the asked teammate's board: which card it is about. */
export function handoffNoteFromMetadata(metadata: string | null | undefined): HandoffNoteLink | null {
  const value = parse(metadata)?.agentHandoffNote as Record<string, unknown> | undefined;
  const cardId = typeof value?.cardId === "number" && Number.isInteger(value.cardId) && value.cardId > 0 ? value.cardId : null;
  const cardChannel = text(value?.cardChannel); const from = text(value?.from); const to = text(value?.to);
  return cardId && cardChannel && from && to ? { cardId, cardChannel, from, to } : null;
}

const THREAD_PARAM = "thread";
/** The card's board with its thread open: Command Chat is the MIB Command board, every other board is its own page. */
export function cardThreadLink(note: { cardId: number; cardChannel: string }): string {
  const board = note.cardChannel === "command" ? "mib-command" : note.cardChannel;
  return `/admin/boards/${encodeURIComponent(board)}?${THREAD_PARAM}=${note.cardId}`;
}
/** The thread a link asks to open (null: none). */
export function readOpenThread(search: string): number | null {
  const raw = new URLSearchParams(search).get(THREAD_PARAM);
  const id = raw === null ? NaN : Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}
/** The address without the link's words, once the thread is open. */
export function withoutOpenThread(search: string): string {
  const params = new URLSearchParams(search);
  params.delete(THREAD_PARAM);
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}

/** "Felix", "Felix and Grant", "Felix, Grant and Maya". */
export function listNames(names: readonly string[]): string {
  const firsts = names.map(name => name.split(/\s+/)[0] || name);
  if (firsts.length <= 1) return firsts[0] ?? "";
  return `${firsts.slice(0, -1).join(", ")} and ${firsts[firsts.length - 1]}`;
}
