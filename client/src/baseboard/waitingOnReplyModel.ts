// Waiting on reply (owner-approved 2026-12-25): the shapes and labels of the top-bar list. Pure, no data loading.
import type { BoardTextConversation } from "./boardTextsModel";

export type WaitingRow = {
  phoneKey: string;
  sessionId: number;
  leadName: string | null;
  leadPhone: string;
  line: string;
  question: string;
  askedBy: string;
  askedAtMs: number;
  waitedMs: number;
};

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** "2 days" (red) once it's over a day; "5 hours" (amber) before. */
export function waitLabel(waitedMs: number): { text: string; late: boolean } {
  if (waitedMs >= DAY) {
    const days = Math.floor(waitedMs / DAY);
    return { text: `${days} day${days === 1 ? "" : "s"}`, late: true };
  }
  const hours = Math.max(1, Math.floor(waitedMs / HOUR));
  return { text: `${hours} hour${hours === 1 ? "" : "s"}`, late: false };
}

export function waitingName(row: Pick<WaitingRow, "leadName" | "leadPhone">): string {
  return row.leadName?.trim() || row.leadPhone || "Unknown";
}

export function waitingInitials(name: string): string {
  const words = name.replace(/[^A-Za-z\s]/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "#";
  return (words[0][0] + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase();
}

/** The text conversation the row opens (the same reply drawer as the Texts list). */
export function waitingConversation(row: WaitingRow): BoardTextConversation {
  return {
    id: row.sessionId, leadName: row.leadName, leadPhone: row.leadPhone, lastMessageText: row.question,
    lastMsgTs: row.askedAtMs, lastMessageTs: row.askedAtMs, hasUnanswered: false, aiSummary: null, personType: "customer",
  };
}
