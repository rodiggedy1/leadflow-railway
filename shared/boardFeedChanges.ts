// Live board updates (owner-approved 2027-01-02, "Build upgraded stage 2"): a board asks only for what changed since the
// copy it already has, instead of downloading the whole feed (up to 500 messages) after every live signal.
// The same approach as Slack, Linear and Discord: every version of a feed has a name, a board says which version it has,
// and the server answers with the new order of the messages plus only the messages that are new or changed.
// If the server no longer knows that version (it restarted, or too much changed), it sends the whole feed as before.

export type FeedRow = { id: number };

/** The server's answer: the whole feed, or only what changed since `since`. */
export type FeedChanges<Row extends FeedRow = FeedRow> =
  | { version: string; full: true; rows: Row[] }
  | { version: string; full: false; since: string; order: number[]; changed: Row[] };

/** What a board keeps of the last answer it used: that version's messages by id. */
export type FeedBase<Row extends FeedRow = FeedRow> = { version: string; rows: Map<number, Row> };

/** How many recent versions of each feed the server remembers (a short fingerprint per message, not the messages). */
export const FEED_VERSIONS_KEPT = 30;

/**
 * The board's new feed from the server's answer and the board's last copy. Messages that did not change keep the very same
 * object as before, so the screen redraws only the cards that changed. Returns null when the answer does not fit the copy
 * (the board then asks for the whole feed).
 */
export function applyFeedChanges<Row extends FeedRow>(base: FeedBase<Row> | null, answer: FeedChanges<Row>): { rows: Row[]; base: FeedBase<Row> } | null {
  if (answer.full) return { rows: answer.rows, base: { version: answer.version, rows: new Map(answer.rows.map((row) => [row.id, row])) } };
  if (!base || base.version !== answer.since) return null;
  const changed = new Map(answer.changed.map((row) => [row.id, row]));
  const rows: Row[] = [];
  for (const id of answer.order) {
    const row = changed.get(id) ?? base.rows.get(id);
    if (!row) return null;
    rows.push(row);
  }
  return { rows, base: { version: answer.version, rows: new Map(rows.map((row) => [row.id, row])) } };
}
