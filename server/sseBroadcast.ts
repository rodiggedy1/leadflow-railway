/**
 * sseBroadcast.ts — Central SSE broadcast hub for the OpsChat real-time layer.
 *
 * Architecture:
 *   - A single in-process client registry holds all active SSE response objects.
 *   - Any server mutation (new message, lead claimed, issue flagged, etc.) calls
 *     `broadcastOpsUpdate(eventType)` to notify every connected agent instantly.
 *   - The frontend `useOpsStream` hook listens and calls `refetch()` on the
 *     relevant tRPC queries — no query logic moves to the server.
 *
 * Event types:
 *   "new_message"     — a message was posted to any channel or job thread
 *   "lead_update"     — a lead was claimed or its metadata changed
 *   "job_update"      — a job status, flag, or issue changed
 *   "reaction_update" — a reaction was added or removed
 *   "reminder_update" — a reminder was set or fired
 *   "agent_status"    — an agent's on-call status changed (call answered/completed)
 *   "phone_update"    — update-lead-phone successfully linked a real phone to a lead
 *   "issue_comment"     — a comment was posted on an issue thread in Command Chat
 *   "lead_assignment"   — a lead was assigned to an agent from Lead Ops
 *   "booking_funnel_update" — a booking funnel record was created or changed
 *   "ping"              — keepalive (sent every 25s to prevent proxy timeouts)
 *   "task_update"       — a task was created, updated, or completed
 *   "cs_mission_update" — a cs_mission was created, updated, or completed
 */

import type { Response } from "express";
import { randomBytes } from "node:crypto";
import { markCommandChatInboxChanged, markSharedChanged } from "./commandChatInboxShared";

export type OpsEventType =
  | "new_message"
  | "lead_update"
  | "job_update"
  | "reaction_update"
  | "reminder_update"
  | "agent_status"
  | "phone_update"
  | "issue_comment"
  | "lead_assignment"
  | "super_alert"
  | "ping"
  | "gmail_new_messages"
  | "missed_call"
  | "missed_call_resolved"
  | "task_update"
  | "cs_mission_update"
  | "booking_funnel_update";

export interface OpsEvent {
  type: OpsEventType;
  /** Optional channel or jobId hint so the client can be selective */
  channel?: string;
  jobId?: number;
  /** For phone_update events */
  leadName?: string;
  newPhone?: string;
  /** For issue_comment events */
  issueKey?: string;
  /** For lead_assignment events */
  assignmentId?: number;
  targetAgentId?: number;
  /** For super_alert events — names of targeted agents (or ['everyone']) */
  targetAgentNames?: string[];
  /** For thread reply events — ID of the parent message */
  threadParentId?: number;
  /** For cs_mission_update events — the conversation session that changed */
  sessionId?: number;
  ts: number;
  /** Numbered changes: this signal's number and the server start it belongs to (not on the keepalive). */
  seq?: number;
  stream?: string;
}

// ── Client registry ────────────────────────────────────────────────────────────
const clients = new Set<Response>();

export function registerOpsClient(res: Response): () => void {
  clients.add(res);
  return () => clients.delete(res);
}

export function getOpsClientCount(): number {
  return clients.size;
}

// ── Numbered changes (owner-approved 2027-01-02, "Build upgraded stage 2") ─────
// Every signal except the keepalive gets the next number, and the last OPS_EVENTS_KEPT are kept in memory (only the short
// signal itself, never customer data beyond what the signal already carries). A board that reconnects says the last number
// it saw (/api/ops-stream?since=...) and gets exactly the signals it missed, the way Slack and Linear catch up. If the
// server restarted (new STREAM_START) or the board missed more than is kept, it reloads as it always has.
export const OPS_EVENTS_KEPT = 500;
const STREAM_START = randomBytes(4).toString("hex");
let lastSeq = 0;
const recent: { seq: number; payload: string }[] = [];

/** Where the stream is now: "<start>.<number of the last signal>". */
export function opsStreamPosition(): string {
  return `${STREAM_START}.${lastSeq}`;
}

/** The signals sent after `position`, oldest first, or null when they can't all be given (the board reloads instead). */
export function opsEventsSince(position: string): string[] | null {
  const match = /^([0-9a-f]{8})\.(\d{1,15})$/.exec(position);
  if (!match || match[1] !== STREAM_START) return null;
  const seen = Number(match[2]);
  if (seen > lastSeq) return null;
  if (seen === lastSeq) return [];
  if (!recent.length || recent[0].seq > seen + 1) return null;
  return recent.filter((event) => event.seq > seen).map((event) => event.payload);
}

// ── Broadcast ──────────────────────────────────────────────────────────────────
export function broadcastOpsUpdate(
  type: OpsEventType,
  extra?: Omit<OpsEvent, "type" | "ts">
): void {
  // A new text or call makes the shared Command Chat text list out of date (owner, 2026-12-28: database cost).
  if (type === "lead_update") markCommandChatInboxChanged();
  // Any other board signal (a post, card, reaction, task...) refreshes the shared board lists (owner, 2026-12-28).
  else if (type !== "ping" && type !== "agent_status") markSharedChanged("board");
  // Numbered and kept even while nobody is connected, so boards that are reconnecting can catch up.
  const numbered = type === "ping" ? null : { seq: ++lastSeq, stream: STREAM_START };
  const event: OpsEvent = { type, ts: Date.now(), ...extra, ...(numbered ?? {}) };
  const payload = `event: ops_update\ndata: ${JSON.stringify(event)}\n\n`;
  if (numbered) {
    recent.push({ seq: numbered.seq, payload });
    if (recent.length > OPS_EVENTS_KEPT) recent.splice(0, recent.length - OPS_EVENTS_KEPT);
  }
  if (clients.size === 0) return; // no-op when nobody is connected

  console.log(`[LeadAlert] Broadcasting SSE type=${type} channel=${(extra as any)?.channel ?? 'n/a'} clients=${clients.size}`);

  for (const res of Array.from(clients)) {
    try {
      res.write(payload);
      // Flush if the response supports it (compression middleware adds flush)
      const r = res as unknown as { flush?: () => void };
      if (typeof r.flush === "function") r.flush();
    } catch {
      // Client disconnected mid-write — remove it
      clients.delete(res);
    }
  }
}

// ── Keepalive ping ─────────────────────────────────────────────────────────────
// Proxies close idle connections after ~30s. Send a ping every 25s to keep them alive.
setInterval(() => {
  if (clients.size > 0) broadcastOpsUpdate("ping");
}, 25_000);
