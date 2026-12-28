/**
 * Board search (owner, 2026-12-28: "Searching boards when you click nothing happens"): a result from another board opens
 * there, on the message itself (?message=123) or, for a thread reply, with its thread open (?thread=123).
 */
const MESSAGE_PARAM = "message";

type SearchHit = { id: number; kind: "channel" | "thread" | "dm"; threadParentId: number | null; channel: string | null };

/** The chat room a result is in: "command" for Command Chat, else the board's key; null for a private message. */
export function searchResultRoom(result: SearchHit): string | null {
  if (result.kind === "dm") return null;
  return result.channel ?? "command";
}

/** Where to go for a result on another board (null: it is on this board, or private). `here` is this board's room. */
export function searchResultLink(result: SearchHit, here: string): string | null {
  const room = searchResultRoom(result);
  if (!room || room === here) return null;
  const board = room === "command" ? "mib-command" : room;
  const base = `/admin/boards/${encodeURIComponent(board)}`;
  if (result.kind === "thread" && result.threadParentId) return `${base}?thread=${result.threadParentId}`;
  return `${base}?${MESSAGE_PARAM}=${result.id}`;
}

/** The message a link asks to show (null: none). */
export function readOpenMessage(search: string): number | null {
  const raw = new URLSearchParams(search).get(MESSAGE_PARAM);
  const id = raw === null ? NaN : Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** The address without the link's words, once the message is shown. */
export function withoutOpenMessage(search: string): string {
  const params = new URLSearchParams(search);
  params.delete(MESSAGE_PARAM);
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}
