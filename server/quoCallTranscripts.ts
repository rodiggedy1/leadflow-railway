/**
 * Quo call transcripts, length and summary (owner, 2026-12-27: "i turned it on" [Quo's AI call transcripts], "so proceed").
 *
 * Why: every Quo call was saved with 0 minutes and no transcript.
 *  - Length: Quo's recording message has no top-level "duration", so it was always 0. The length now comes from the
 *    recording's own length, else from when the call was answered and when it ended.
 *  - Transcript: Quo's transcript message is dropped when it arrives before the call is saved. After a call is saved,
 *    LeadFlow now asks Quo for the transcript (a read-only GET), at 1, 3, 10 and 30 minutes, until it is ready, and saves
 *    it only when the call has none yet. Nothing is sent, charged or changed at Quo.
 *  - Summary: Quo's AI summary is read when someone opens one call (calls_list), never saved (no place for it without a
 *    database change).
 */

export const TRANSCRIPT_PULL_DELAYS_MS = [60_000, 180_000, 600_000, 1_800_000] as const;
const QUO_API = "https://api.openphone.com/v1";

/**
 * Read-only GET of a Quo call's AI transcript or AI summary. Docs: GET /v1/call-transcripts/{callId} and
 * GET /v1/call-summaries/{callId}. Returns the JSON body, null when Quo has none (404), and undefined when it could not
 * be read (try again later). Goes through the Quo gate at the lowest priority, like the recording read.
 */
export async function fetchQuoCallText(kind: "transcript" | "summary", callId: string): Promise<unknown | null | undefined> {
  const [{ ENV }, { quoFetch }] = await Promise.all([import("./_core/env"), import("./quoGate")]);
  const apiKey = ENV.openPhoneApiKey;
  if (!apiKey || !/^AC[A-Za-z0-9]+$/.test(callId)) return undefined;
  const path = kind === "transcript" ? "call-transcripts" : "call-summaries";
  try {
    const res = await quoFetch(`${QUO_API}/${path}/${encodeURIComponent(callId)}`, {
      headers: { Authorization: apiKey, "Content-Type": "application/json" },
    }, { priority: "background", label: `call ${kind}` });
    if (res.status === 404) return null;
    if (!res.ok) {
      console.error(`[CallTranscript] Quo ${kind} read HTTP ${res.status} for callId=${callId}`);
      return undefined;
    }
    return await res.json();
  } catch (err) {
    console.error(`[CallTranscript] Quo ${kind} read failed for callId=${callId}:`, err);
    return undefined;
  }
}

type Obj = Record<string, any>;
const object = (value: unknown): Obj | null => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : null;
const instant = (value: unknown): number | null => typeof value === "string" && value.trim() && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
const positiveSeconds = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
};

/** The call's length in seconds: Quo's own number if it sends one, else the recording's length, else answered → ended. 0 when unknown. */
export function callLengthSeconds(call: unknown, recording?: unknown): number {
  const c = object(call), r = object(recording);
  const own = positiveSeconds(c?.duration);
  if (own !== null) return own;
  const recorded = positiveSeconds(r?.duration);
  if (recorded !== null) return recorded;
  const answered = instant(c?.answeredAt), ended = instant(c?.completedAt);
  if (answered !== null && ended !== null && ended > answered) return Math.round((ended - answered) / 1000);
  return 0;
}

export type TranscriptRead =
  | { kind: "ready"; dialogue: Obj[]; durationSeconds: number | null }
  | { kind: "not_ready" }
  | { kind: "none" };

/** Reads Quo's GET /v1/call-transcripts answer. Only a completed transcript of this same call, with words in it, is "ready". */
export function readQuoTranscript(body: unknown, callId: string): TranscriptRead {
  if (body === undefined) return { kind: "not_ready" };
  if (body === null) return { kind: "none" };
  const data = object(object(body)?.data);
  if (!data || data.callId !== callId) return { kind: "none" };
  if (data.status !== "completed") return data.status === "failed" ? { kind: "none" } : { kind: "not_ready" };
  const dialogue = Array.isArray(data.dialogue)
    ? data.dialogue.filter((turn: unknown) => typeof object(turn)?.content === "string" && (turn as Obj).content.trim())
    : [];
  if (!dialogue.length) return { kind: "none" };
  return { kind: "ready", dialogue, durationSeconds: positiveSeconds(data.duration) };
}

/** Reads Quo's GET /v1/call-summaries answer: the summary lines and next steps, or null. */
export function readQuoSummary(body: unknown, callId: string): { summary: string[]; nextSteps: string[] } | null {
  const data = object(object(body)?.data);
  if (!data || data.callId !== callId || (data.status !== undefined && data.status !== "completed")) return null;
  const lines = (value: unknown) => (Array.isArray(value) ? value : typeof value === "string" ? [value] : [])
    .filter((line): line is string => typeof line === "string" && !!line.trim()).map((line) => line.trim().slice(0, 1000)).slice(0, 30);
  const summary = lines(data.summary), nextSteps = lines(data.nextSteps);
  return summary.length || nextSteps.length ? { summary, nextSteps } : null;
}

export interface TranscriptPullDeps {
  /** Quo's answer: the body, null for none (404), undefined when it could not be read. */
  read(callId: string): Promise<unknown | null | undefined>;
  /** Saves the transcript only if the call has none yet; true when it was saved. */
  save(callId: string, dialogueJson: string, durationSeconds: number | null): Promise<boolean>;
  /** Runs after this pull saved the transcript (Instinct's call task, coaching notes). */
  onSaved(callId: string, dialogue: Obj[]): void;
  /** True when the call already has a transcript (for example Quo's transcript message arrived). */
  hasTranscript(callId: string): Promise<boolean>;
}

/** One try. "saved" and "done" stop the tries; "wait" tries again at the next delay. */
export async function pullQuoTranscriptOnce(callId: string, deps: TranscriptPullDeps): Promise<"saved" | "done" | "wait"> {
  if (await deps.hasTranscript(callId)) return "done";
  const read = readQuoTranscript(await deps.read(callId), callId);
  if (read.kind === "not_ready") return "wait";
  if (read.kind === "none") return "wait";
  if (!(await deps.save(callId, JSON.stringify(read.dialogue), read.durationSeconds))) return "done";
  deps.onSaved(callId, read.dialogue);
  return "saved";
}

/** Tries at each delay until the transcript is saved or the call has one. In memory: a restart drops the remaining tries. */
export function scheduleQuoTranscriptPull(callId: string, deps: TranscriptPullDeps,
  timer: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms).unref?.(),
  delays: readonly number[] = TRANSCRIPT_PULL_DELAYS_MS): void {
  const at = (index: number) => {
    if (index >= delays.length) {
      console.warn(`[CallTranscript] Quo had no transcript for callId=${callId} after ${delays.length} tries`);
      return;
    }
    timer(() => {
      pullQuoTranscriptOnce(callId, deps)
        .then((result) => {
          if (result === "saved") console.log(`[CallTranscript] Transcript pulled from Quo for callId=${callId}`);
          if (result === "wait") at(index + 1);
        })
        .catch((err) => { console.error(`[CallTranscript] Pull failed for callId=${callId}:`, err); at(index + 1); });
    }, delays[index]!);
  };
  at(0);
}
