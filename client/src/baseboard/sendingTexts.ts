// Instant send (owner-approved 2026-12-22, "it should be instant"): a text shows in the conversation the moment Send is
// pressed and the box empties at once, the way iMessage, WhatsApp and Slack work. The real send (saving it, then Quo)
// carries on in the background. Until Quo has taken it the text says "Sending…"; if it couldn't be sent it says
// "Not sent" and the words go back in the box. Used by the text window (boards, ⌘K, Leads) and the Inbox page.
// Display only: the server, Quo, the pacing gate, wording and who it's sent from are unchanged.

export type TextSendState = "sending" | "failed";
export type SentText = { id: string; sessionKey: string; content: string; ts: number; state: TextSendState };

/** A saved text is the one just sent when its words match and it was saved within this long of pressing Send. */
export const SAME_TEXT_MS = 15_000;
export const SEND_STATE_LABEL: Record<TextSendState, string> = { sending: "Sending…", failed: "Not sent" };
export const NOT_SENT_NOTICE = "Text not sent. It's back in the box so you can try again.";

let sequence = 0;
/** A text the person just sent, on the screen at once ("Sending…"). sessionKey: the conversation it was sent in. */
export function newSentText(sessionKey: string, content: string, nowMs: number): SentText {
  sequence += 1;
  return { id: `send-${nowMs}-${sequence}`, sessionKey, content, ts: nowMs, state: "sending" };
}

/** The label under an outgoing text: the newest matching send in this conversation still going, or not sent. */
export function sendStateFor(sends: SentText[], sessionKey: string, message: { content: string; ts?: number }): TextSendState | null {
  for (let index = sends.length - 1; index >= 0; index -= 1) {
    const send = sends[index];
    if (send.sessionKey === sessionKey && send.content === message.content && Math.abs((message.ts ?? 0) - send.ts) < SAME_TEXT_MS) return send.state;
  }
  return null;
}

/** Quo took it (or it was already sent once): the label goes. It couldn't be sent: it says "Not sent". */
export function withSendResult(sends: SentText[], id: string, result: "sent" | "failed"): SentText[] {
  return result === "sent" ? sends.filter((send) => send.id !== id) : sends.map((send) => send.id === id ? { ...send, state: "failed" } : send);
}

/** The server's answer to a send: the text went out, or not. A duplicate (the same words already sent seconds ago)
 *  counts as sent: the first one is on its way. */
export function sendOutcome(result: { success?: boolean; smsSent?: boolean; duplicate?: boolean } | null | undefined): "sent" | "failed" {
  if (!result) return "failed";
  if (result.duplicate) return "sent";
  if (result.success === false || result.smsSent === false) return "failed";
  return "sent";
}

/** Words that couldn't be sent go back in the box, unless something new has been typed there since. */
export function restoreDraft(current: string, text: string): string {
  return current.trim() ? current : text;
}
