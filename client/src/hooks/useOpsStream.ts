/**
 * useOpsStream — manages the /api/ops-stream SSE connection.
 *
 * Usage:
 *   useOpsStream({
 *     onNewMessage: () => refetchMessages(),
 *     onJobUpdate:  () => refetchJobs(),
 *     onLeadUpdate: () => refetchCommandData(),
 *     onReactionUpdate: () => refetchReactions(),
 *   }, { enabled: isAuthenticated });
 *
 * The hook:
 *   - Only opens the EventSource when `enabled` is true (default: true)
 *   - Calls the appropriate callback when an ops_update event arrives
 *   - Automatically reconnects with exponential back-off (max 60s) on disconnect
 *   - Closes the connection on unmount or when enabled becomes false
 *   - Falls back gracefully if EventSource is not supported
 */

import { useEffect, useRef } from "react";

export type OpsStreamCallbacks = {
  onNewMessage?: (channel?: string, jobId?: number, threadParentId?: number) => void;
  onJobUpdate?: (jobId?: number) => void;
  onLeadUpdate?: () => void;
  onReactionUpdate?: () => void;
  onReminderUpdate?: () => void;
  /** Called when an agent's on-call status changes */
  onAgentStatus?: () => void;
  /** Called when the SSE connection is established or re-established. caughtUp: every signal missed while away was just
   *  delivered (numbered changes, options.catchUp), so nothing needs a full reload. */
  onConnected?: (info: { caughtUp: boolean }) => void;
  /** Called when update-lead-phone successfully links a real phone to a lead */
  onPhoneUpdate?: (leadName: string, newPhone: string) => void;
  /** Called when a comment is posted on an issue thread in Command Chat */
  onIssueComment?: (issueKey: string) => void;
  /** Called when a lead is assigned to an agent from Lead Ops */
  onLeadAssignment?: (assignmentId: number, targetAgentId: number) => void;
  /** Called when a super-alert (double-tag) is posted in Command Chat */
  onSuperAlert?: (targetAgentNames: string[]) => void;
  /** Called when a missed inbound call is detected */
  onMissedCall?: (callerPhone: string, phoneNumberLabel: string) => void;
  onMissedCallResolved?: () => void;
  /** Called when new Gmail messages arrive via Pub/Sub push */
  onGmailNewMessages?: () => void;
  /** Called when a task is created, updated, or completed */
  onTaskUpdate?: () => void;
  /** Called when a cs_mission is created, updated, or completed for a session */
  onCsMissionUpdate?: (sessionId: number) => void;
  /** Called after a booking funnel record is created or changed */
  onBookingFunnelUpdate?: () => void;
};

// Minimum 5s before first reconnect attempt — prevents thundering herd when
// multiple tabs reconnect simultaneously after a deploy or server restart.
const MIN_RETRY_MS = 5_000;
const MAX_RETRY_MS = 60_000;

export function useOpsStream(
  callbacks: OpsStreamCallbacks,
  options?: { enabled?: boolean; label?: string; catchUp?: boolean }
) {
  const cbRef = useRef(callbacks);
  cbRef.current = callbacks; // always up-to-date without re-running the effect

  const enabled = options?.enabled ?? true;
  const labelRef = useRef(options?.label ?? "(unlabeled)");
  labelRef.current = options?.label ?? "(unlabeled)";
  // Live board updates (owner-approved 2027-01-02): on reconnect, ask for the signals missed while away.
  const catchUpRef = useRef(options?.catchUp ?? false);
  catchUpRef.current = options?.catchUp ?? false;

  useEffect(() => {
    if (!enabled) return; // do not connect until authenticated
    if (typeof EventSource === "undefined") return; // SSR / old browser guard

    let es: EventSource | null = null;
    let retryDelay = MIN_RETRY_MS;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let unmounted = false;
    // The last numbered signal this connection saw: "<server start>.<number>".
    let stream = "";
    let lastSeq = 0;

    function connect() {
      if (unmounted) return;

      const since = catchUpRef.current && stream ? `?since=${encodeURIComponent(`${stream}.${lastSeq}`)}` : "";
      es = new EventSource(`/api/ops-stream${since}`, { withCredentials: true });

      es.addEventListener("connected", (e: MessageEvent) => {
        retryDelay = MIN_RETRY_MS; // reset back-off on successful connect
        let caughtUp = false;
        try {
          const info = JSON.parse(e.data) as { position?: string; caughtUp?: boolean };
          const match = typeof info.position === "string" ? /^([0-9a-f]+)\.(\d+)$/.exec(info.position) : null;
          if (match) {
            lastSeq = Math.max(stream === match[1] ? lastSeq : 0, Number(match[2]));
            stream = match[1];
          }
          caughtUp = catchUpRef.current && info.caughtUp === true;
        } catch { /* older server: no numbering */ }
        cbRef.current.onConnected?.({ caughtUp });
      });

      es.addEventListener("ops_update", (e: MessageEvent) => {
        try {
          const event = JSON.parse(e.data) as {
            seq?: number;
            stream?: string;
            type: string;
            channel?: string;
            jobId?: number;
            threadParentId?: number;
            leadName?: string;
            newPhone?: string;
            issueKey?: string;
            assignmentId?: number;
            targetAgentId?: number;
            targetAgentNames?: string[];
            sessionId?: number;
            callerPhone?: string;
            phoneNumberLabel?: string;
          };
          if (typeof event.seq === "number" && typeof event.stream === "string") {
            // A signal this connection already handled (only possible around a catch-up): skip it.
            if (catchUpRef.current && event.stream === stream && event.seq <= lastSeq) return;
            if (event.stream !== stream) { stream = event.stream; lastSeq = 0; }
            lastSeq = Math.max(lastSeq, event.seq);
          }

          switch (event.type) {
            case "new_message":
              cbRef.current.onNewMessage?.(event.channel, event.jobId, event.threadParentId);
              break;
            case "issue_comment":
              cbRef.current.onIssueComment?.(event.issueKey ?? "");
              break;
            case "job_update":
              cbRef.current.onJobUpdate?.(event.jobId);
              break;
            case "lead_update":
              cbRef.current.onLeadUpdate?.();
              break;
            case "reaction_update":
              cbRef.current.onReactionUpdate?.();
              break;
            case "reminder_update":
              cbRef.current.onReminderUpdate?.();
              break;
            case "agent_status":
              cbRef.current.onAgentStatus?.();
              break;
            case "phone_update":
              cbRef.current.onPhoneUpdate?.(event.leadName ?? "", event.newPhone ?? "");
              break;
            case "lead_assignment":
              cbRef.current.onLeadAssignment?.(event.assignmentId ?? 0, event.targetAgentId ?? 0);
              break;
            case "super_alert":
              cbRef.current.onSuperAlert?.((event as { targetAgentNames?: string[] }).targetAgentNames ?? []);
              break;
            case "gmail_new_messages":
              cbRef.current.onGmailNewMessages?.();
              break;
            case "missed_call":
              cbRef.current.onMissedCall?.(event.callerPhone ?? "", event.phoneNumberLabel ?? "");
              break;
            case "missed_call_resolved":
              cbRef.current.onMissedCallResolved?.();
              break;
            case "task_update":
              cbRef.current.onTaskUpdate?.();
              break;
            case "cs_mission_update":
              cbRef.current.onCsMissionUpdate?.(event.sessionId ?? 0);
              break;
            case "booking_funnel_update":
              cbRef.current.onBookingFunnelUpdate?.();
              break;
            case "ping":
              // keepalive — no action needed
              break;
          }
        } catch {
          // malformed event — ignore
        }
      });

      es.onerror = () => {
        es?.close();
        es = null;
        if (unmounted) return;

        // Exponential back-off with ±20% jitter — spreads reconnects across
        // multiple tabs so they don't all hit the server simultaneously.
        const jitter = retryDelay * 0.2 * (Math.random() * 2 - 1);
        const delay = Math.round(retryDelay + jitter);
        retryTimer = setTimeout(() => {
          retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
          connect();
        }, delay);
      };
    }

    connect();

    return () => {
      unmounted = true;
      if (retryTimer) clearTimeout(retryTimer);
      es?.close();
    };
  }, [enabled]); // re-run when enabled flips true after login
}
