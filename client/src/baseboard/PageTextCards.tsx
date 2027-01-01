// New-text cards on every Baseboard page (owner-approved 2027-01-01, "Every page"). The boards already load the text list
// and pass it to the shell; on every other page this loads the same list (same query, same 15-second refresh as the boards)
// and reads the same "opened on this computer" mark the boards keep, so the same cards show everywhere. A click on a card
// opens the text in the existing reply drawer on the Command board (the link the top bar search already uses there).
// Read only: it never changes the "opened" mark itself, sends nothing and changes no conversation.
import { useEffect, useMemo, useState } from "react";
import { navigate } from "wouter/use-browser-location";
import { trpc } from "@/lib/trpc";
import { SMS_SEEN_STORAGE_KEY, loadSmsSeenStore, unreadSmsIds } from "@/lib/smsTextAlerts";
import type { CommandSearchTexts } from "./BoardTexts";
import { openTextHref, type BoardTextConversation } from "./boardTextsModel";
import { customerPortraitFor } from "./inboxModel";
import { TextArrivalCards } from "./NewTextsButton";

const QUIET = { retry: false, throwOnError: false, refetchOnWindowFocus: false } as const;

/** A row of the text list: the board fields plus who wrote the newest message (the "not opened" count reads it). */
type TextRow = BoardTextConversation & { lastSenderRole: string | null };

const readSeen = (raw: string | null | undefined) => loadSmsSeenStore(raw, Date.now());

export function PageTextCards() {
  const inbox = trpc.commandCenter.listCommandChatInbox.useQuery(undefined, { ...QUIET, staleTime: 30_000, refetchInterval: 15_000 });
  // The boards own this mark (opening a text there saves it); here it is only read, and followed when another tab changes it.
  const [seen, setSeen] = useState(() => readSeen(typeof window === "undefined" ? null : window.localStorage?.getItem(SMS_SEEN_STORAGE_KEY)));
  useEffect(() => {
    const onStorage = (event: StorageEvent) => { if (event.key === SMS_SEEN_STORAGE_KEY) setSeen(readSeen(event.newValue)); };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const rows = useMemo(() => ((inbox.data ?? []) as unknown as TextRow[]).filter((conversation) => Boolean(conversation.leadPhone)), [inbox.data]);
  const texts = useMemo<CommandSearchTexts>(() => ({
    conversations: rows,
    onOpen: (conversation) => navigate(openTextHref(conversation)),
    portraitFor: customerPortraitFor,
  }), [rows]);
  const unreadIds = useMemo(() => unreadSmsIds(seen, rows), [seen, rows]);
  return <TextArrivalCards texts={texts} unreadIds={unreadIds} />;
}
