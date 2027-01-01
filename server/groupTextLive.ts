/**
 * Group texts in the live app (owner-approved 2026-12-23, ./groupTexts): each text goes out exactly as an AI teammate's
 * single team text does (the CS line through the shared Quo gate, then added to that person's text conversation), the
 * card refreshes, and the teammate posts one line under the card once everyone has answered.
 */
import type { GroupTextDeps, GroupTextRow, SendResult } from "./groupTexts";

type Db = any;
const lastRefresh = new Map<number, number>();
const REFRESH_GAP_MS = 5_000;

/**
 * Not sent: Quo clearly refused it (a 4xx answer, including a 429 after the rate limiter's own retries), or Quo isn't set
 * up. Delivery uncertain: a Quo server error (500-504), a timeout (408), no answer or a dropped connection, since the
 * text may have gone out anyway. Uncertain texts are never resent by bulk Retry or on their own.
 */
export function sendOutcome(error: string | undefined): SendResult {
  const text = error ?? "unknown error";
  const status = /^OpenPhone API returned (\d{3})/.exec(text);
  const code = status ? Number(status[1]) : null;
  const definite = (code !== null && code >= 400 && code < 500 && code !== 408) || (code === null && /credentials not configured/i.test(text));
  return definite ? { ok: false, error: `The text was not sent (${text}).` }
    : { ok: false, unsure: true, error: `Delivery uncertain (${text}). It may have arrived.` };
}

export function liveGroupTextDeps(db: Db): GroupTextDeps {
  return {
    send: async (phone, body, name, group) => {
      const [{ sendSms }, { ENV }, { appendCsOutboundMessage }, { groupRecipientStillVerified }] = await Promise.all([
        import("./openphone"), import("./_core/env"), import("./sms/appendCsOutboundMessage"), import("./maya/recipientCheck")]);
      // Recipient check (owner-approved 2027-01-01): checked again just before it goes out; not sent when it doesn't check out.
      const checked = await groupRecipientStillVerified({ db, messageId: group.requestMessageId ?? 0, rootId: null }, { phone, name });
      if (!checked.ok) return { ok: false, error: `Not sent: ${checked.error}` };
      const result = await sendSms({ to: phone, content: body, fromNumberId: ENV.openPhoneCsNumberId || undefined });
      if (!result.success) return sendOutcome(result.error);
      await appendCsOutboundMessage({ db, recipientPhone: phone, recipientName: name, message: body, senderName: group.agent,
        ...(result.messageId ? { openPhoneMessageId: result.messageId } : {}) });
      return { ok: true, messageId: result.messageId ?? null };
    },
    // The card refreshes itself while sending; this only nudges open boards, at most every 5 seconds per group text.
    changed: (group) => {
      const at = Date.now();
      if (at - (lastRefresh.get(group.id) ?? 0) < REFRESH_GAP_MS) return;
      lastRefresh.set(group.id, at);
      void import("./sseBroadcast").then(({ broadcastOpsUpdate }) => broadcastOpsUpdate("new_message" as never, { channel: group.channel } as never)).catch(() => undefined);
    },
    postSummary: async (group: GroupTextRow, body: string) => {
      const [{ readChatRow, postMayaMessage }, { timerTeammate }, { broadcastOpsUpdate }, { sendPushToAll }] = await Promise.all([
        import("./maya/chat"), import("./maya/live"), import("./sseBroadcast"), import("./webPush")]);
      const card = await readChatRow(db, group.cardMessageId);
      const teammate = card ? timerTeammate({ channel: group.channel, authorName: group.agent }) : null;
      if (!card || !teammate) return;
      await postMayaMessage(db, card, body, { broadcast: (event, data) => broadcastOpsUpdate(event as never, data as never), push: (input) => sendPushToAll(input as never) },
        null, teammate);
    },
  };
}

/** The every-minute check (scheduled jobs): carries on group texts a restart interrupted and posts finished summaries. */
export async function resumeGroupTextsLive(): Promise<number> {
  try {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return 0;
    const { resumeGroupTexts } = await import("./groupTexts");
    return await resumeGroupTexts(db, liveGroupTextDeps(db));
  } catch (error) {
    console.error("[Group text] minute check stopped:", error instanceof Error ? error.message : error);
    return 0;
  }
}
