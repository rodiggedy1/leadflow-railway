// Live board updates (owner-approved 2027-01-02, "Build upgraded stage 2"). The Settings switch "Live board updates" (on unless
// an admin turns it off) decides whether boards:
//   - catch up on the live signals they missed after a reconnect instead of reloading everything (useOpsStream catchUp);
//   - download only what changed in a feed after a live signal (this file; ../../../shared/boardFeedChanges.ts);
//   - show Claim / Mark done at once, and check in full every 2 minutes.
// Off: boards work exactly as before. Nothing here saves anything; the last answer of the switch is remembered in this
// browser only so a reload knows it at once.
import { useEffect } from "react";
import { applyFeedChanges, type FeedBase, type FeedChanges, type FeedRow } from "@shared/boardFeedChanges";
import { trpc } from "./trpc";

const REMEMBERED = "leadflow-live-board-updates";

function rememberedSwitch(): boolean | null {
  try {
    const value = localStorage.getItem(REMEMBERED);
    return value === "on" ? true : value === "off" ? false : null;
  } catch { return null; }
}

/** The switch, for every staff screen. On by default, as on the server. */
export function useLiveBoardUpdates(enabled = true): boolean {
  const state = trpc.opsChat.liveBoardUpdates.useQuery(undefined, { enabled, retry: false, staleTime: 5 * 60_000, refetchOnWindowFocus: false, trpc: { context: { batch: "background" } } });
  const on = state.data?.enabled;
  useEffect(() => {
    if (on === undefined) return;
    try { localStorage.setItem(REMEMBERED, on ? "on" : "off"); } catch { /* browser storage is optional */ }
  }, [on]);
  return on ?? rememberedSwitch() ?? true;
}

/** With the switch on, boards check their feed in full this often (the safety check); off, they keep their own interval. */
export const LIVE_BOARD_SAFETY_CHECK_MS = 120_000;
/** After this long in another tab, a board catches up at once when you come back. */
export const LIVE_BOARD_AWAY_CATCH_UP_MS = 5 * 60_000;

type Utils = ReturnType<typeof trpc.useUtils>;
type ChannelRows = NonNullable<ReturnType<Utils["opsChat"]["listChannelMessages"]["getData"]>>;
type Row = ChannelRows[number];

// Each channel's last version from the server, by message id (this tab only, forgotten on reload).
const bases = new Map<string, FeedBase<Row>>();
const running = new Map<string, Promise<unknown>>();

async function loadChanges(utils: Utils, channel: string): Promise<void> {
  const shown = utils.opsChat.listChannelMessages.getData({ channel });
  const ask = (since: string | null) => utils.client.opsChat.channelFeedChanges.query({ channel, since }, { context: { batch: "none" } }) as Promise<FeedChanges<Row & FeedRow>>;
  let result = applyFeedChanges(bases.get(channel) ?? null, await ask(bases.get(channel)?.version ?? null));
  if (!result) result = applyFeedChanges(null, await ask(null));
  if (!result) throw new Error("feed changes did not fit");
  bases.set(channel, result.base);
  // Someone reloaded the feed while this ran: theirs is at least as new, keep it.
  if (utils.opsChat.listChannelMessages.getData({ channel }) !== shown) return;
  utils.opsChat.listChannelMessages.setData({ channel }, result.rows as ChannelRows);
}

/**
 * A live signal says this channel's feed changed. Switch on: fetch only what changed and update the feed in place (cards that
 * didn't change are not redrawn). Switch off, nothing shown yet, or anything going wrong: reload the whole feed as before.
 */
export function refreshChannelFeed(utils: Utils, channel: string, live: boolean): Promise<unknown> {
  if (!live || !utils.opsChat.listChannelMessages.getData({ channel })) return utils.opsChat.listChannelMessages.invalidate({ channel });
  const previous = running.get(channel) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => loadChanges(utils, channel))
    .catch(() => { bases.delete(channel); return utils.opsChat.listChannelMessages.invalidate({ channel }); })
    .finally(() => { if (running.get(channel) === next) running.delete(channel); });
  running.set(channel, next);
  return next;
}

/** Sign-out: forget the versions this tab kept. */
export function forgetFeedVersions(): void {
  bases.clear();
}
