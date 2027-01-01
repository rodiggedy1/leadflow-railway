// The last exchange on a text card (owner, 2027-01-01: "it has the client name and message and then the instinct reply at
// the bottom in smaller text"). The text list only keeps a conversation's newest message, which is the reply once someone
// answered, so the card reads the customer's last text and the reply after it from the same history the reply drawer
// loads (leads.getCsConversation, kept for 30 minutes, so opening the card's drawer is instant too). Read only.
import { trpc } from "@/lib/trpc";
import { TEXT_HISTORY_OPTIONS } from "./textHistory";

export type TextExchange = {
  /** The customer's (or cleaner's) last text. */
  customer: string | null;
  /** The newest reply after it, and who sent it ("Instinct" when the history doesn't say). */
  reply: string | null;
  replier: string | null;
};

type HistoryEntry = { role?: unknown; content?: unknown; senderName?: unknown };

const words = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;

/** From the conversation's saved history (a JSON list of messages, oldest first). Staff notes are not replies. */
export function lastExchange(messageHistory: unknown): TextExchange | null {
  let entries: HistoryEntry[] = [];
  try {
    const parsed = typeof messageHistory === "string" ? JSON.parse(messageHistory) : messageHistory;
    if (Array.isArray(parsed)) entries = parsed.filter((entry) => entry && typeof entry === "object");
  } catch { return null; }
  let customerAt = -1;
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i]!.role === "user" && words(entries[i]!.content)) { customerAt = i; break; }
  if (customerAt < 0) return null;
  let reply: HistoryEntry | null = null;
  for (let i = entries.length - 1; i > customerAt; i--) if (entries[i]!.role === "assistant" && words(entries[i]!.content)) { reply = entries[i]!; break; }
  return {
    customer: words(entries[customerAt]!.content),
    reply: reply ? words(reply.content) : null,
    replier: reply ? words(reply.senderName) ?? "Instinct" : null,
  };
}

/** The card's last exchange; null while it loads or when the history can't be read (the card then shows what it did before). */
export function useTextExchange(sessionId: number, enabled: boolean): TextExchange | null {
  const history = trpc.leads.getCsConversation.useQuery({ sessionId }, {
    enabled: enabled && Number.isSafeInteger(sessionId) && sessionId > 0,
    staleTime: 30_000, retry: false, throwOnError: false, refetchOnWindowFocus: false, ...TEXT_HISTORY_OPTIONS,
  });
  const data = history.data as { messageHistory?: unknown } | undefined;
  return data ? lastExchange(data.messageHistory) : null;
}
