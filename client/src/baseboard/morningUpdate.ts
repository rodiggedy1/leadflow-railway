// Home's morning update (owner-approved 2026-12-19): the AI teammates with duties and today's updates
// (server/maya/morning.ts, morningUpdate.today), turned into Home's cards, the stage and "What needs your attention".
import { BB_BOARDS, COMMAND_CHAT_HREF } from "./shellModel";
import { PORTRAITS } from "./homeBriefing";
import { teammatePhoto } from "./boardRoom";
import { morningSpeech } from "@shared/morningVoice";

export type MorningCheckView = { text: string; ok: boolean; note?: string };
export type MorningReportView = {
  name: string; role: string; channel: string; status: "needs_attention" | "on_track"; title: string; intro: string; spoken: string;
  checks: MorningCheckView[]; audioUrl: string | null; seconds: number | null; at: number; introduced?: boolean;
};
export type MorningAgentView = {
  key: string; name: string; role: string; channel: string; duties: string[];
  report: MorningReportView | null; result: { ok: boolean; reason?: string } | null; messageId: number | null;
};
export type MeetingOpeningView = { text: string; audioUrl: string | null; seconds: number | null; at: number };
export type MorningTodayView = { date: string; time: string; running: boolean; ranAt: number | null; agents: MorningAgentView[];
  /** Maya's opening for today's meeting (owner-approved 2026-12-20), once today's check has written it. */
  opening?: MeetingOpeningView | null };

export type HomeBriefingView = {
  key: string; name: string; dept: string; title: string; summary: string; detail: string; priority: string; urgent: boolean;
  action: string; href: string; portrait: string | null; text: string | null; audio: string | null; seconds: number | null;
  /** The update's id for the player and "heard" (a newer update from Refresh counts as new); null before the first check. */
  voiceKey: string | null;
};

/** The teammate's chat: Maya's is Command Chat, the others' their board. */
export function boardFor(channel: string): { label: string; href: string } {
  const board = BB_BOARDS.find((item) => item.key === channel);
  return board ? { label: board.label, href: board.href } : { label: "Command Chat", href: COMMAND_CHAT_HREF };
}

/** The stored clip's link, opened the way chat attachments are (Cloudflare dev links through the app's media proxy). */
export function morningAudioSrc(url: string | null | undefined): string | null {
  if (!url) return null;
  return url.includes(".r2.dev/") ? `/api/media-proxy?url=${encodeURIComponent(url)}` : url;
}

export function portraitFor(name: string): string | null {
  return PORTRAITS[name.toLowerCase()] ?? teammatePhoto(name) ?? null;
}

/** The pill's length: the clip's own, else worked out the prototype's way (about 2.4 words a second). */
export function clipSeconds(text: string, seconds: number | null | undefined): number {
  return seconds && seconds > 0 ? seconds : Math.ceil(text.split(/\s+/).length / 2.4);
}

/** One card per teammate with duties: their update, or where their check stands. */
export function homeBriefings(today: MorningTodayView): HomeBriefingView[] {
  return today.agents.map((agent) => {
    const board = boardFor(agent.channel);
    const report = agent.report;
    const failed = !report && agent.result && !agent.result.ok;
    const bad = report ? report.checks.filter((check) => !check.ok).length : 0;
    const duties = agent.duties.length;
    return {
      key: agent.key, name: agent.name, dept: agent.role || board.label,
      title: report ? report.title : today.running ? "Checking now…" : failed ? "Couldn't check this morning" : `Checks at ${today.time}`,
      summary: report ? report.spoken : `I check ${duties === 1 ? "one thing" : `${duties} things`} every morning: ${agent.duties.join("; ")}.`,
      detail: report ? `${report.checks.length} checked · ${bad ? `${bad} need${bad === 1 ? "s" : ""} attention` : "all fine"}` : failed ? "Press Refresh to try again." : `Every morning at ${today.time}.`,
      priority: report ? (report.status === "needs_attention" ? "Needs attention" : "On track") : today.running ? "Checking…" : failed ? "Couldn't check" : "Not checked yet",
      urgent: Boolean(report && report.status === "needs_attention") || Boolean(failed),
      action: `Open ${board.label}`, href: board.href, portrait: portraitFor(agent.name),
      // Out loud (owner-approved 2026-12-20): name and job first, sign-off last, as in the clip (clips made before
      // that have neither, so their transcript matches what is heard).
      text: report ? (report.introduced || !report.audioUrl ? morningSpeech(agent.name, agent.role, report.spoken) : report.spoken) : null, audio: report ? morningAudioSrc(report.audioUrl) : null, seconds: report?.seconds ?? null,
      voiceKey: report ? `${agent.key}@${report.at}` : null,
    };
  });
}

/** Every ⚠️ in today's updates, in the teammates' order. */
export function attentionItems(today: MorningTodayView): Array<{ key: string; name: string; dept: string; text: string; note: string | null; href: string; portrait: string | null }> {
  return today.agents.flatMap((agent) => (agent.report?.checks ?? []).filter((check) => !check.ok).map((check, index) => ({
    key: `${agent.key}:${index}`, name: agent.name, dept: agent.role || boardFor(agent.channel).label, text: check.text, note: check.note ?? null,
    href: boardFor(agent.channel).href, portrait: portraitFor(agent.name),
  })));
}

/** The Morning meeting with today's real updates: everyone with duties, in the page's order (owner, 2026-12-20: "make
 *  sure the entire team with duties is present"; those with no update yet can still be asked), and the prototype's
 *  opening question followed by each update, in the order Home plays them. */
export function meetingFromBriefings(cards: HomeBriefingView[]): { team: Array<{ key: string; name: string; role: string; portrait: string | null }>; lines: Array<{ who: string; text: string }> } {
  const spoke = cards.filter((card) => card.voiceKey && card.text);
  return {
    team: cards.map((card) => ({ key: card.voiceKey && card.text ? card.voiceKey : card.key, name: card.name, role: card.dept, portrait: card.portrait })),
    lines: [{ who: "You", text: "Hey team, how are things going today?" }, ...spoke.map((card) => ({ who: card.name, text: card.text! }))],
  };
}

export type MeetingLineView = { who: string; text: string };

/** Maya's opening as something the player plays (its own key, so a newer one after Refresh is new), or null. */
export function meetingOpening(today: MorningTodayView): { key: string; who: string; text: string; audio: string | null; seconds: number | null } | null {
  const opening = today.opening;
  if (!opening?.text) return null;
  return { key: `meeting-opening@${opening.at}`, who: "Maya", text: opening.text, audio: morningAudioSrc(opening.audioUrl), seconds: opening.seconds };
}

/** The meeting's transcript with Maya's opening first after the greeting. */
export function withOpening(lines: MeetingLineView[], opening: { who: string; text: string } | null): MeetingLineView[] {
  if (!opening) return lines;
  const at = lines[0]?.who === "You" ? 1 : 0;
  return [...lines.slice(0, at), { who: opening.who, text: opening.text }, ...lines.slice(at)];
}

/** The teammate behind a meeting tile (the tile's key is the update's player key, "channel:Name@time"). */
export function meetingAgentKey(voiceKey: string): string {
  const at = voiceKey.lastIndexOf("@");
  return at > 0 ? voiceKey.slice(0, at) : voiceKey;
}

/** The meeting's teammates with the one who should listen first (speaking now, or spoke last) at the front. */
export function meetingOrder(keys: readonly string[], first: string | null): string[] {
  return first && keys.includes(first) ? [first, ...keys.filter((key) => key !== first)] : [...keys];
}

/** "0:12", "1:05" — the pill's length. */
export function clipLabel(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
