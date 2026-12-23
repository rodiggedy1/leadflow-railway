/**
 * The exact words an AI teammate sent (owner-approved 2026-12-23), kept on their action record as `sent` so the board can
 * show them in a quote under the message. Display only: nothing reads it to decide anything.
 */

/** The most of a sent message kept (a text is 1600 characters at most; a longer email is cut with "…"). */
export const SENT_TEXT_MAX = 1600;

export function sentText(body: string): string {
  return body.length > SENT_TEXT_MAX ? `${body.slice(0, SENT_TEXT_MAX - 1)}…` : body;
}
