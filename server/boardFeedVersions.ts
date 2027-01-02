/**
 * Live board updates (owner-approved 2027-01-02, "Build upgraded stage 2"): names each version of a board feed and answers
 * "what changed since version X" (see ../shared/boardFeedChanges.ts).
 *
 * - Memory only: for each channel, the last FEED_VERSIONS_KEPT versions, each as a short fingerprint per message (never the
 *   messages themselves). Nothing is written anywhere; a restart simply forgets them and boards get the whole feed once.
 * - The feed itself is the same shared copy every board already gets (./commandChatInboxShared), built by the same code,
 *   so the messages, their order and what is hidden are exactly as before.
 */
import { createHash, randomBytes } from "node:crypto";
import { FEED_VERSIONS_KEPT, type FeedChanges, type FeedRow } from "../shared/boardFeedChanges";

type Version = { name: string; prints: Map<number, string> };
type Channel = { byFeed: WeakMap<object, Version>; versions: Version[] };

/** Changes on every start, so a board never mixes up versions from before a restart. */
const START = randomBytes(4).toString("hex");
const channels = new Map<string, Channel>();
const MAX_CHANNELS = 100;
let counter = 0;

function fingerprint(row: FeedRow): string {
  return createHash("sha1").update(JSON.stringify(row)).digest("base64").slice(0, 16);
}

function channelFor(channel: string): Channel {
  let entry = channels.get(channel);
  if (!entry) {
    if (channels.size >= MAX_CHANNELS) channels.delete(channels.keys().next().value as string);
    entry = { byFeed: new WeakMap(), versions: [] };
    channels.set(channel, entry);
  }
  return entry;
}

/** The version name of this exact feed copy (the shared copy is the same object until something changes). */
function versionOf(entry: Channel, rows: readonly FeedRow[]): Version {
  const known = entry.byFeed.get(rows);
  if (known) return known;
  const prints = new Map<number, string>();
  for (const row of rows) prints.set(row.id, fingerprint(row));
  // Same messages as the newest version (rebuilt, nothing changed): keep its name, so boards get an empty answer.
  const newest = entry.versions[entry.versions.length - 1];
  const newestOrder = newest ? Array.from(newest.prints.keys()) : [];
  const same = Boolean(newest) && newestOrder.length === rows.length && rows.every((row, index) => newestOrder[index] === row.id && newest.prints.get(row.id) === prints.get(row.id));
  const version: Version = same ? newest : { name: `${START}.${++counter}`, prints };
  if (!same) {
    entry.versions.push(version);
    if (entry.versions.length > FEED_VERSIONS_KEPT) entry.versions.splice(0, entry.versions.length - FEED_VERSIONS_KEPT);
  }
  entry.byFeed.set(rows, version);
  return version;
}

/** The answer for a board that has version `since` (or nothing) of this channel's feed. */
export function feedChangesSince<Row extends FeedRow>(channel: string, rows: Row[], since: string | null): FeedChanges<Row> {
  const entry = channelFor(channel);
  const current = versionOf(entry, rows);
  const base = since ? entry.versions.find((version) => version.name === since) : undefined;
  if (!base) return { version: current.name, full: true, rows };
  const changed = base === current ? [] : rows.filter((row) => base.prints.get(row.id) !== current.prints.get(row.id));
  return { version: current.name, full: false, since: base.name, order: rows.map((row) => row.id), changed };
}

/** Tests only. */
export function forgetFeedVersionsForTests(): void {
  channels.clear();
}
