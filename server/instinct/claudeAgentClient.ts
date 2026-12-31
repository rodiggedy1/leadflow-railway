/**
 * Verified saved-agent transport for optional human-reviewed SMS drafts.
 * Importing this file performs no I/O. Runtime uses only global fetch and the
 * caller's ANTHROPIC_API_KEY environment variable; no application wiring exists.
 * Official wire definitions: Managed Agents sessions/tools/events-and-streaming
 * and anthropics/anthropic-sdk-typescript src/resources/beta/{agents,sessions}.
 * runInitialLeadDraft (no tools) can instead use the direct Messages API through the
 * official SDK; see CLAUDE_TRANSPORT below.
 */
import Anthropic from "@anthropic-ai/sdk";
export const EXISTING_AGENT_ID = "agent_01Naiw8VvfB75yd2VWUtVP6v";
export const EXISTING_AGENT_VERSION = 1;
/** Model every session runs on, set per session. The saved agent is not changed; its other model settings
 * (effort etc.) are copied unchanged. Roll back by setting this to "claude-opus-5-5". */
export const SESSION_MODEL_ID = "claude-sonnet-5-6";
export const EXISTING_ENVIRONMENT_ID = "env_01U7m4FNwLv7iecyqyKfFFsW";
export const ANTHROPIC_VERSION = "2026-10-21";
export const ANTHROPIC_BETA = "managed-agents-2026-04-01";
const ORIGIN = "https://api.anthropic.com";

type ObjectValue = Record<string, unknown>;
export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: ObjectValue;
}
export interface Backend {
  tools: Array<ToolDefinition>;
  /** Return confirmed JSON only. Reject on HTTP ambiguity/unknown mutation outcome.
   * The backend owns schema validation, synthetic-only authority and idempotency.
   * Provider acknowledgement receipts below do NOT assert business success.
   */
  callTool(name: string, input: ObjectValue, providerEventId: string): Promise<unknown>;
}
/** Safe projections only: never config, prompt, auth headers or error bodies. */
export interface ObservedEvent {
  id: string;
  type: string;
  name?: string;
  input?: ObjectValue;
  texts?: string[];
  stopReason?: string;
}
export interface TraceEntry {
  stage: "http_response" | "configuration_verified" | "session_created" |
    "session_verified" | "tool_started" | "tool_result_acknowledged" |
    "tool_replay_suppressed" | "completed" | "failed";
  sessionId?: string;
  method?: "GET" | "POST";
  path?: string;
  status?: number;
  providerEventId?: string;
  toolName?: string;
  code?: ClientErrorCode;
}
export interface RunOptions {
  /** Must be the isolated synthetic backend, never a production dispatch adapter. */
  backend: Backend;
  /** Verbatim simulated-SMS context; this client adds no system/model overrides. */
  simulatedPayload: string;
  signal?: AbortSignal;
  onEvent?: (event: ObservedEvent) => void | Promise<void>;
  onTrace?: (entry: TraceEntry) => void | Promise<void>;
}
/** Private session overrides used only by the dedicated first-lead entrypoint. */
interface SessionRunOptions extends RunOptions {
  systemOverride?: string;
  allowEmptyTools?: true;
  /** AI cost recording (owner-approved 2026-12-29, separate labels): what this session is for. A label only. */
  usageKind?: string;
}
export interface ToolReceipt {
  providerEventId: string;
  name: string;
  resultJson: string;
  resultEventId: string;
  delivery: "acknowledged";
  /** An identical replay reuses this receipt locally once; never resends a POST. */
  replayMetadataReused: boolean;
}
export interface RunResult {
  sessionId: string;
  agentId: typeof EXISTING_AGENT_ID;
  agentVersion: typeof EXISTING_AGENT_VERSION;
  environmentId: typeof EXISTING_ENVIRONMENT_ID;
  agentMessages: Array<{ providerEventId: string; text: string }>;
  /** Last buffered agent.message text; a simulated SMS, NOT proof of SMS delivery. */
  finalSmsText: string;
  toolCalls: ToolReceipt[];
}
export type ClientErrorCode = "MISSING_API_KEY" | "INVALID_BACKEND" |
  "INVALID_PAYLOAD" | "AGENT_MISMATCH" | "UNSAFE_AGENT" |
  "ENVIRONMENT_MISMATCH" | "SESSION_MISMATCH" | "PROVIDER_HTTP_ERROR" |
  "PROVIDER_TRANSPORT_ERROR" | "UNKNOWN_POST_OUTCOME" | "INVALID_RESPONSE" |
  "INVALID_EVENT" | "PROVIDER_SESSION_ERROR" | "UNSAFE_TOOL" |
  "TOOL_OUTCOME_UNKNOWN" | "REPLAY_CONFLICT" | "INCOMPLETE_TURN" |
  "CANCELLED" | "HOOK_FAILED";
export class ManagedAgentDemoError extends Error {
  readonly name = "ManagedAgentDemoError";
  constructor(
    public readonly code: ClientErrorCode,
    public readonly sessionId?: string,
    public readonly status?: number,
    public readonly outcome: "not_started" | "rejected" | "unknown" = "unknown",
  ) {
    // No provider/backend exception, error body, request header or key is retained.
    super(`Isolated Managed Agent demo stopped: ${code}`);
  }
}

function object(value: unknown): value is ObjectValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
/** Canonical JSON comparison ignores object-key order, not types or array order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (object(value)) return `{${Object.keys(value).sort().map(key =>
    `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error("Not JSON");
  return encoded;
}
function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
const RESERVED_NAMES = new Set([
  "bash", "read", "write", "edit", "glob", "grep", "web_fetch", "web_search",
]);
function customTools(backend: Backend, allowEmptyTools = false): Array<ToolDefinition & { type: "custom" }> {
  if (!backend || typeof backend.callTool !== "function" || !Array.isArray(backend.tools) ||
      (backend.tools.length === 0 && !allowEmptyTools)) throw new ManagedAgentDemoError("INVALID_BACKEND", undefined, undefined, "not_started");
  const names = new Set<string>();
  return backend.tools.map(tool => {
    if (!object(tool) || !nonempty(tool.name) || !/^[A-Za-z0-9_-]{1,128}$/.test(tool.name) ||
        RESERVED_NAMES.has(tool.name) || /^(mcp__|ant__)/.test(tool.name) ||
        names.has(tool.name) || !nonempty(tool.description) ||
        !object(tool.input_schema) || tool.input_schema.type !== "object" ||
        Object.keys(tool).some(key => !["name", "description", "input_schema"].includes(key))) {
      throw new ManagedAgentDemoError("INVALID_BACKEND", undefined, undefined, "not_started");
    }
    names.add(tool.name);
    try {
      return { type: "custom", name: tool.name, description: tool.description,
        input_schema: jsonClone(tool.input_schema) };
    } catch {
      throw new ManagedAgentDemoError("INVALID_BACKEND", undefined, undefined, "not_started");
    }
  });
}
function sameTools(value: unknown, expected: Array<ToolDefinition & { type: "custom" }>): boolean {
  if (!Array.isArray(value) || value.length !== expected.length) return false;
  if (!value.every(tool => object(tool) && tool.type === "custom" && nonempty(tool.name))) return false;
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return canonical([...value].sort(byName)) === canonical([...expected].sort(byName));
}
function emptyArray(value: unknown): boolean {
  return Array.isArray(value) && value.length === 0;
}
/** Cancel waiting locally. Cannot undo an already-started backend mutation. */
async function abortable<T>(promise: Promise<T>, signal: AbortSignal, sessionId?: string): Promise<T> {
  if (signal.aborted) {
    // The operation/hook was evaluated before this helper. Observe late failure
    // even when cancellation wins before Promise.race can attach its handlers.
    void promise.catch(() => undefined);
    throw new ManagedAgentDemoError("CANCELLED", sessionId);
  }
  let listener: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    listener = () => reject(new ManagedAgentDemoError("CANCELLED", sessionId));
    signal.addEventListener("abort", listener, { once: true });
  });
  try { return await Promise.race([promise, cancelled]); }
  finally { if (listener) signal.removeEventListener("abort", listener); }
}

interface SseFrame { event: string | null; data: string }
/** SSE parser: UTF-8 chunks, CR/LF/CRLF boundaries, comments and multiline data. */
async function* frames(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal,
  sessionId: string): AsyncGenerator<SseFrame> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "", event: string | null = null;
  let data: string[] = [];
  function takeLine(line: string): SseFrame | undefined {
    if (line.charCodeAt(0) === 0xfeff) line = line.slice(1);
    if (line === "") {
      const frame = event !== null || data.length ? { event, data: data.join("\n") } : undefined;
      event = null; data = [];
      return frame;
    }
    const colon = line.indexOf(":");
    if (colon === 0) return;
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(line[colon + 1] === " " ? colon + 2 : colon + 1);
    if (field === "event") event = value;
    if (field === "data") data.push(value);
  }
  while (true) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try { chunk = await abortable(reader.read(), signal, sessionId); }
    catch (error) {
      if (error instanceof ManagedAgentDemoError) throw error;
      throw new ManagedAgentDemoError("PROVIDER_TRANSPORT_ERROR", sessionId);
    }
    try { text += chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true }); }
    catch { throw new ManagedAgentDemoError("INVALID_EVENT", sessionId); }
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char !== "\n" && char !== "\r") continue;
      if (char === "\r" && i + 1 === text.length && !chunk.done) break;
      const frame = takeLine(text.slice(start, i));
      if (char === "\r" && text[i + 1] === "\n") i++;
      start = i + 1;
      if (frame) yield frame;
    }
    text = text.slice(start);
    if (chunk.done) return; // Unterminated frame is not evidence of completion.
  }
}

/** Creates only a NEW session; never accepts an existing session ID. No retries. */
async function runManagedAgentSession(options: SessionRunOptions): Promise<RunResult> {
  const tools = customTools(options.backend, options.allowEmptyTools === true);
  if (!nonempty(options.simulatedPayload)) {
    throw new ManagedAgentDemoError("INVALID_PAYLOAD", undefined, undefined, "not_started");
  }
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key || !key.trim()) throw new ManagedAgentDemoError("MISSING_API_KEY", undefined, undefined, "not_started");
  const controller = new AbortController();
  const signal = controller.signal;
  let sessionId: string | undefined;
  let sessionModelId = SESSION_MODEL_ID;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (options.signal?.aborted) controller.abort();
  const checkCancelled = () => {
    if (signal.aborted) throw new ManagedAgentDemoError("CANCELLED", sessionId);
  };
  const measured = measureSession();
  let finished = false;
  async function trace(entry: TraceEntry): Promise<void> {
    if (!options.onTrace) return;
    try { await abortable(Promise.resolve(options.onTrace({ ...entry })), signal, sessionId); }
    catch (error) {
      if (error instanceof ManagedAgentDemoError && error.code === "CANCELLED") throw error;
      throw new ManagedAgentDemoError("HOOK_FAILED", sessionId);
    }
  }
  async function observe(event: ObservedEvent): Promise<void> {
    if (!options.onEvent) return;
    try { await abortable(Promise.resolve(options.onEvent(jsonClone(event))), signal, sessionId); }
    catch (error) {
      if (error instanceof ManagedAgentDemoError && error.code === "CANCELLED") throw error;
      throw new ManagedAgentDemoError("HOOK_FAILED", sessionId);
    }
  }
  async function request(method: "GET" | "POST", path: string, body?: unknown,
    streaming = false): Promise<Response> {
    checkCancelled();
    let response: Response;
    try {
      response = await abortable(globalThis.fetch(`${ORIGIN}${path}`, {
        method, redirect: "error", signal,
        headers: {
          "x-api-key": key!, "anthropic-version": ANTHROPIC_VERSION,
          "anthropic-beta": ANTHROPIC_BETA,
          ...(streaming ? { accept: "text/event-stream" } : { accept: "application/json" }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), signal, sessionId);
    } catch (error) {
      if (error instanceof ManagedAgentDemoError && error.code === "CANCELLED") throw error;
      throw new ManagedAgentDemoError(method === "POST" ? "UNKNOWN_POST_OUTCOME" :
        "PROVIDER_TRANSPORT_ERROR", sessionId);
    }
    await trace({ stage: "http_response", method, path, status: response.status, sessionId });
    if (!response.ok) {
      // Never consume/log an error body. Every POST failure stops without a retry.
      void response.body?.cancel().catch(() => undefined);
      const ambiguous = method === "POST" && (response.status >= 500 || response.status === 408);
      throw new ManagedAgentDemoError(ambiguous ? "UNKNOWN_POST_OUTCOME" : "PROVIDER_HTTP_ERROR",
        sessionId, response.status, ambiguous ? "unknown" : "rejected");
    }
    return response;
  }
  async function jsonRequest(method: "GET" | "POST", path: string, body?: unknown): Promise<ObjectValue> {
    const response = await request(method, path, body);
    try {
      const value: unknown = await abortable(response.json(), signal, sessionId);
      if (!object(value)) throw new Error("Object required");
      return value;
    } catch (error) {
      if (error instanceof ManagedAgentDemoError && error.code === "CANCELLED") throw error;
      throw new ManagedAgentDemoError(method === "POST" ? "UNKNOWN_POST_OUTCOME" : "INVALID_RESPONSE", sessionId);
    }
  }
  // Send acknowledgement is checked, not inferred from HTTP success alone.
  async function send(event: ObjectValue): Promise<string> {
    const reply = await jsonRequest("POST", `/v1/sessions/${sessionId}/events`, { events: [event] });
    if (!Array.isArray(reply.data) || reply.data.length !== 1 || !object(reply.data[0])) {
      throw new ManagedAgentDemoError("UNKNOWN_POST_OUTCOME", sessionId);
    }
    const echo = reply.data[0];
    if (!nonempty(echo.id) || echo.type !== event.type ||
        !Array.isArray(echo.content) || canonical(echo.content) !== canonical(event.content) ||
        (event.type === "user.custom_tool_result" &&
          (echo.custom_tool_use_id !== event.custom_tool_use_id || !nonempty(echo.processed_at) || echo.is_error === true))) {
      throw new ManagedAgentDemoError("UNKNOWN_POST_OUTCOME", sessionId);
    }
    return echo.id;
  }
  try {
    checkCancelled();
    const base = await jsonRequest("GET", `/v1/agents/${EXISTING_AGENT_ID}`);
    if (base.type !== "agent" || base.id !== EXISTING_AGENT_ID || base.version !== EXISTING_AGENT_VERSION ||
        base.archived_at !== null || !object(base.model) || !nonempty(base.model.id) ||
        !(base.system === null || typeof base.system === "string")) {
      throw new ManagedAgentDemoError("AGENT_MISMATCH", undefined, undefined, "not_started");
    }
    // A session-local tools override cannot isolate a separate predefined agent.
    // Do not silently disable/modify saved orchestration: refuse instead.
    if (base.multiagent !== null) throw new ManagedAgentDemoError("UNSAFE_AGENT", undefined, undefined, "not_started");
    const environment = await jsonRequest("GET", `/v1/environments/${EXISTING_ENVIRONMENT_ID}`);
    if (environment.type !== "environment" || environment.id !== EXISTING_ENVIRONMENT_ID ||
        environment.archived_at !== null || !object(environment.config) ||
        !["cloud", "self_hosted"].includes(String(environment.config.type))) {
      throw new ManagedAgentDemoError("ENVIRONMENT_MISMATCH", undefined, undefined, "not_started");
    }
    await trace({ stage: "configuration_verified" });
    // AI cost Phase 3: the model chosen for this job in Settings → AI models (Sonnet 5.6 unless changed).
    sessionModelId = options.usageKind ? await (await import("../aiModels")).modelForKind(options.usageKind).catch(() => SESSION_MODEL_ID) : SESSION_MODEL_ID;
    const sessionModel: ObjectValue = { ...(base.model as ObjectValue), id: sessionModelId };
    const session = await jsonRequest("POST", "/v1/sessions", {
      agent: { type: "agent_with_overrides", id: EXISTING_AGENT_ID,
        version: EXISTING_AGENT_VERSION, model: sessionModel, tools, mcp_servers: [], skills: [],
        ...(options.systemOverride === undefined ? {} : { system: options.systemOverride }) },
      environment_id: EXISTING_ENVIRONMENT_ID,
    });
    if (nonempty(session.id) && /^sesn_[A-Za-z0-9]+$/.test(session.id)) sessionId = session.id;
    if (!sessionId) throw new ManagedAgentDemoError("SESSION_MISMATCH");
    await trace({ stage: "session_created", sessionId });
    const resolved = session.agent;
    if (session.type !== "session" || session.environment_id !== EXISTING_ENVIRONMENT_ID ||
        session.status !== "idle" || session.archived_at !== null || session.budget !== null ||
        !emptyArray(session.resources) || !emptyArray(session.vault_ids) ||
        (session.deployment_id !== undefined && session.deployment_id !== null) ||
        !object(resolved) || resolved.type !== "agent" || resolved.id !== EXISTING_AGENT_ID ||
        resolved.version !== EXISTING_AGENT_VERSION || resolved.multiagent !== null ||
        !object(resolved.model) || Object.keys(sessionModel).some(key => canonical((resolved.model as ObjectValue)[key]) !== canonical(sessionModel[key])) ||
        resolved.system !== (options.systemOverride === undefined ? base.system : options.systemOverride) ||
        !sameTools(resolved.tools, tools) || !emptyArray(resolved.mcp_servers) || !emptyArray(resolved.skills)) {
      throw new ManagedAgentDemoError("SESSION_MISMATCH", sessionId);
    }
    await trace({ stage: "session_verified", sessionId });
    const stream = await request("GET", `/v1/sessions/${sessionId}/events/stream`, undefined, true);
    if (!stream.body || !stream.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) {
      void stream.body?.cancel().catch(() => undefined);
      throw new ManagedAgentDemoError("INVALID_RESPONSE", sessionId);
    }
    reader = stream.body.getReader(); // Open BEFORE message; provider emits only subsequent events.
    const sentMessageId = await send({ type: "user.message",
      content: [{ type: "text", text: options.simulatedPayload }] });
    const calls = new Map<string, { signature: string; receipt: ToolReceipt }>();
    const seen = new Map<string, string>();
    const agentMessages: RunResult["agentMessages"] = [];
    const toolNames = new Set(tools.map(tool => tool.name));
    for await (const frame of frames(reader, signal, sessionId)) {
      checkCancelled();
      if (frame.event === "ping" || frame.event === null || frame.data === "") continue;
      if (frame.event === "error") throw new ManagedAgentDemoError("PROVIDER_SESSION_ERROR", sessionId);
      let event: ObjectValue;
      try {
        const parsed: unknown = JSON.parse(frame.data);
        if (!object(parsed) || !nonempty(parsed.type) || !nonempty(parsed.id)) throw new Error("Event required");
        event = parsed;
      } catch { throw new ManagedAgentDemoError("INVALID_EVENT", sessionId); }
      const id = event.id as string, type = event.type as string;
      const signature = canonical(event);
      if (type === "agent.custom_tool_use") {
        if (!nonempty(event.name) || !toolNames.has(event.name) || !object(event.input) ||
            (event.session_thread_id !== undefined && event.session_thread_id !== null)) {
          throw new ManagedAgentDemoError("UNSAFE_TOOL", sessionId);
        }
        const callSignature = canonical({ name: event.name, input: event.input });
        const prior = calls.get(id);
        if (prior) {
          if (prior.signature !== callSignature) throw new ManagedAgentDemoError("REPLAY_CONFLICT", sessionId);
          if (!prior.receipt.replayMetadataReused) {
            prior.receipt.replayMetadataReused = true;
            await trace({ stage: "tool_replay_suppressed", sessionId, providerEventId: id, toolName: event.name });
          }
          continue; // Already acknowledged: no backend execution and no second POST.
        }
        if (seen.has(id)) throw new ManagedAgentDemoError("REPLAY_CONFLICT", sessionId);
        seen.set(id, signature);
        await observe({ id, type, name: event.name, input: event.input });
        await trace({ stage: "tool_started", sessionId, providerEventId: id, toolName: event.name });
        checkCancelled();
        let resultJson: string;
        try {
          const result = await abortable(Promise.resolve(options.backend.callTool(event.name,
            jsonClone(event.input), id)), signal, sessionId);
          const encoded = JSON.stringify(result);
          if (encoded === undefined) throw new Error("JSON result required");
          resultJson = encoded;
        } catch (error) {
          if (error instanceof ManagedAgentDemoError && error.code === "CANCELLED") throw error;
          // A thrown backend HTTP/timeout error cannot prove a mutation failed.
          throw new ManagedAgentDemoError("TOOL_OUTCOME_UNKNOWN", sessionId);
        }
        const resultEventId = await send({ type: "user.custom_tool_result", custom_tool_use_id: id,
          content: [{ type: "text", text: resultJson }] });
        calls.set(id, { signature: callSignature, receipt: { providerEventId: id, name: event.name,
          resultJson, resultEventId, delivery: "acknowledged", replayMetadataReused: false } });
        await trace({ stage: "tool_result_acknowledged", sessionId, providerEventId: id, toolName: event.name });
        continue;
      }
      if (seen.has(id)) {
        if (seen.get(id) !== signature) throw new ManagedAgentDemoError("REPLAY_CONFLICT", sessionId);
        continue;
      }
      seen.set(id, signature);
      measured.event(event);
      if (["session.error", "session.status_terminated", "session.deleted", "session.status_rescheduled"].includes(type)) {
        // Error event bodies are not exposed through hooks.
        await observe({ id, type });
        throw new ManagedAgentDemoError("PROVIDER_SESSION_ERROR", sessionId);
      }
      if (["agent.tool_use", "agent.tool_result", "agent.mcp_tool_use", "agent.mcp_tool_result"].includes(type)) {
        throw new ManagedAgentDemoError("UNSAFE_TOOL", sessionId);
      }
      if (type === "agent.message") {
        if (!Array.isArray(event.content) || !event.content.every(block => object(block) &&
          ((block.type === "text" && typeof block.text === "string") || block.type === "redacted"))) {
          throw new ManagedAgentDemoError("INVALID_EVENT", sessionId);
        }
        const texts = event.content.filter(block => block.type === "text").map(block => block.text as string);
        agentMessages.push({ providerEventId: id, text: texts.join("") });
        await observe({ id, type, texts });
      } else if (type === "session.status_idle") {
        if (!object(event.stop_reason) || !nonempty(event.stop_reason.type)) {
          throw new ManagedAgentDemoError("INVALID_EVENT", sessionId);
        }
        await observe({ id, type, stopReason: event.stop_reason.type });
        if (event.stop_reason.type === "end_turn") {
          const finalSmsText = agentMessages.at(-1)?.text;
          if (!finalSmsText?.trim() || (event.stop_details !== undefined && event.stop_details !== null)) {
            throw new ManagedAgentDemoError("INCOMPLETE_TURN", sessionId);
          }
          await trace({ stage: "completed", sessionId });
          finished = true;
          return { sessionId, agentId: EXISTING_AGENT_ID, agentVersion: EXISTING_AGENT_VERSION,
            environmentId: EXISTING_ENVIRONMENT_ID, agentMessages, finalSmsText,
            toolCalls: Array.from(calls.values(), entry => ({ ...entry.receipt })) };
        }
        if (event.stop_reason.type !== "requires_action" || !Array.isArray(event.stop_reason.event_ids) ||
            !event.stop_reason.event_ids.every(blockedId => typeof blockedId === "string" && calls.has(blockedId))) {
          throw new ManagedAgentDemoError("INCOMPLETE_TURN", sessionId);
        }
        // Results were already answered immediately, before this idle event.
      } else if (type === "user.message") {
        if (id !== sentMessageId || canonical(event.content) !== canonical([{ type: "text", text: options.simulatedPayload }])) {
          throw new ManagedAgentDemoError("INVALID_EVENT", sessionId);
        }
        await observe({ id, type });
      } else if (type === "user.custom_tool_result") {
        const prior = typeof event.custom_tool_use_id === "string" ? calls.get(event.custom_tool_use_id) : undefined;
        if (!prior || id !== prior.receipt.resultEventId || event.is_error === true ||
          canonical(event.content) !== canonical([{ type: "text", text: prior.receipt.resultJson }])) {
          throw new ManagedAgentDemoError("INVALID_EVENT", sessionId);
        }
        await observe({ id, type });
      } else if (type === "span.model_request_end") {
        if (event.is_error === true) throw new ManagedAgentDemoError("PROVIDER_SESSION_ERROR", sessionId);
        await observe({ id, type });
      } else if (["agent.thinking", "agent.thread_context_compacted", "session.status_running", "session.usage", "span.model_request_start"].includes(type)) {
        await observe({ id, type });
      } else if (["session.thread_created", "session.thread_status_running", "session.thread_status_idle"].includes(type)) {
        // Only the primary thread can exist: saved and resolved multiagent are null.
        if (event.agent_name !== base.name || (event.workflow_run_id !== undefined && event.workflow_run_id !== null)) {
          throw new ManagedAgentDemoError("UNSAFE_AGENT", sessionId);
        }
        await observe({ id, type });
      } else {
        // Do not infer success for unfamiliar outcomes, updates or tool families.
        throw new ManagedAgentDemoError("INVALID_EVENT", sessionId);
      }
    }
    throw new ManagedAgentDemoError("INCOMPLETE_TURN", sessionId);
  } catch (error) {
    const safe = error instanceof ManagedAgentDemoError ? error : new ManagedAgentDemoError("INVALID_RESPONSE", sessionId);
    // Failure hook is best-effort and has only fixed codes; it cannot change outcome.
    // Never wait on this notification: user cancellation must remain reliable.
    try {
      void Promise.resolve(options.onTrace?.({ stage: "failed", sessionId, code: safe.code })).catch(() => undefined);
    } catch { /* redacted */ }
    throw safe;
  } finally {
    measured.tell(options.usageKind ?? "agent_session", sessionModelId, finished);
    controller.abort();
    options.signal?.removeEventListener("abort", onAbort);
    if (reader) {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
}

export interface GeneralSmsDraftOptions {
  readonly reviewOnly: true;
  readonly backend: Backend;
  readonly reviewPayload: string;
  readonly signal?: AbortSignal;
  readonly onEvent?: RunOptions["onEvent"];
  readonly onTrace?: RunOptions["onTrace"];
}
/** General human-review drafting through the SAME saved agent/version/session
 * transport. One read-only context tool; no proposal, scheduling, write or send.
 * This passive entrypoint does not activate customer traffic or grant reads. */
export function runGeneralSmsDraft(options: GeneralSmsDraftOptions): Promise<RunResult> {
  if (options.reviewOnly !== true || !options.backend || !Array.isArray(options.backend.tools) ||
      options.backend.tools.length !== 1 || options.backend.tools[0].name !== "get_customer_context") {
    throw new ManagedAgentDemoError("INVALID_BACKEND", undefined, undefined, "not_started");
  }
  const backend: Backend = {
    tools: options.backend.tools,
    callTool(name, input, providerEventId) {
      if (name !== "get_customer_context") throw new ManagedAgentDemoError("UNSAFE_TOOL");
      return options.backend.callTool(name, input, providerEventId);
    },
  };
  return runManagedAgentSession({ backend, simulatedPayload: options.reviewPayload, usageKind: "staff_draft",
    signal: options.signal, onEvent: options.onEvent, onTrace: options.onTrace });
}

export interface InitialLeadDraftOptions {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly signal?: AbortSignal;
  readonly onEvent?: RunOptions["onEvent"];
  readonly onTrace?: RunOptions["onTrace"];
  /** How long the shared instructions stay cached on the direct connection (default 5 minutes). */
  readonly cacheTtl?: "5m" | "1h";
  /** AI cost (owner-approved 2026-12-29): how many characters at the start of systemPrompt are the same for every request of
   * this kind. Only that part is kept for reuse, so a paragraph that depends on the customer no longer stores everything
   * again. The instructions sent are systemPrompt, word for word, with or without it. Direct connection only. */
  readonly sharedSystemChars?: number;
  /** Texts (owner-approved 2026-12-02): the answer's JSON shape, enforced by the Claude API (structured outputs). Direct
   * connection only. If the API ever rejects the schema itself, the same request runs once without it (read leniently). */
  readonly outputSchema?: Record<string, unknown>;
  /** AI cost recording (owner-approved 2026-12-28): what this request is for, saved in ai_usage with its token counts.
   * A label only; it never changes the request. */
  readonly usageKind?: string;
}

/** Which connection runInitialLeadDraft uses. ROLLBACK: set to "managed_agents" and release;
 * that restores the previous saved-agent session path unchanged. No database impact. */
export const CLAUDE_TRANSPORT: "messages_api" | "managed_agents" = "messages_api";
/** The saved agent's effort setting, sent explicitly on the direct connection. */
export const MESSAGES_API_EFFORT = "low";
export const MESSAGES_API_MAX_TOKENS = 16000;

/** Token usage for one direct request. Counts only: never prompt, reply or customer text. */
export interface MessagesApiUsageLog {
  transport: "messages_api";
  messageId: string;
  model: string;
  cacheTtl: "5m" | "1h";
  inputTokens: number;
  cacheCreation5mTokens: number;
  cacheCreation1hTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  stopReason: string | null;
  durationMs: number;
}
/** AI cost recording (owner-approved 2026-12-28): told the token counts of each direct request (counts and the caller's
 * label only; never prompt, reply or customer text). Set once by server/aiUsage.ts; null = nothing is told. */
export type MessagesApiUsageListener = (entry: { kind: string | null; model: string; inputTokens: number; cacheReadTokens: number;
  cacheWriteTokens: number; outputTokens: number;
  /** Owner-approved 2026-12-29 (AI cost monitoring): the one-hour part of the cache write, how long the request took, why it
   * stopped, and the size in characters of the fixed instructions and the customer part (sizes only, never the text). */
  cacheWrite1hTokens?: number; durationMs?: number; stopReason?: string | null; systemChars?: number; messageChars?: number;
  /** A saved-agent session (owner-approved 2026-12-29, separate labels): whether it finished, and its AI calls one by one. */
  ok?: boolean; calls?: AgentSessionCall[] }) => void;
/** One AI call inside a saved-agent session: counts and times only. */
export type AgentSessionCall = { atMs: number; durationMs: number; inputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; outputTokens: number };
/** Reads the token counts the provider reports in a session's own events (nothing extra is requested) and hands them to the
 * listener when the session ends. Never throws and never changes the session. */
export function measureSession() {
  const calls: AgentSessionCall[] = [];
  let startedMs = 0;
  return {
    event(event: { [key: string]: unknown }): void {
      if (event.type === "span.model_request_start") startedMs = Date.now();
      if (event.type !== "span.model_request_end") return;
      const usage = (event.model_usage && typeof event.model_usage === "object" ? event.model_usage : {}) as Record<string, unknown>;
      const now = Date.now();
      calls.push({ atMs: startedMs || now, durationMs: startedMs ? now - startedMs : 0, inputTokens: Number(usage.input_tokens) || 0,
        cacheReadTokens: Number(usage.cache_read_input_tokens) || 0, cacheWriteTokens: Number(usage.cache_creation_input_tokens) || 0,
        outputTokens: Number(usage.output_tokens) || 0 });
      startedMs = 0;
    },
    tell(kind: string, model: string, ok: boolean): void {
      if (!calls.length) return;
      const sum = (key: "inputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "outputTokens") => calls.reduce((total, call) => total + call[key], 0);
      try {
        usageListener?.({ kind, model, ok, calls, inputTokens: sum("inputTokens"), cacheReadTokens: sum("cacheReadTokens"),
          cacheWriteTokens: sum("cacheWriteTokens"), outputTokens: sum("outputTokens") });
      } catch { /* recording never changes the outcome */ }
    },
  };
}
let usageListener: MessagesApiUsageListener | null = null;
export function setMessagesApiUsageListener(listener: MessagesApiUsageListener | null): void {
  usageListener = listener;
}

function logMessagesApiUsage(entry: MessagesApiUsageLog): void {
  try { console.info(`[claude-usage] ${JSON.stringify(entry)}`); } catch { /* logging never changes the outcome */ }
}

/** The fixed instructions, stored for reuse up to the end of the part every request of this kind shares (all of it without one). */
function systemBlocks(text: string, shared: number | undefined, ttl: "5m" | "1h"): Anthropic.TextBlockParam[] {
  const cache_control = { type: "ephemeral" as const, ttl };
  if (!shared || !Number.isSafeInteger(shared) || shared < 1 || shared >= text.length) return [{ type: "text", text, cache_control }];
  return [{ type: "text", text: text.slice(0, shared), cache_control }, { type: "text", text: text.slice(shared) }];
}

/** Direct Messages API request: the same model, effort, instructions and customer text as the
 * saved-agent session, no tools, the SDK's automatic retries OFF (callers keep their own single
 * retry), refusal fallback off. The fixed instructions are the only cached block; the customer
 * part is the single user message after the cache marker and is never part of the cached prefix. */
async function runMessagesApiDraft(options: InitialLeadDraftOptions): Promise<RunResult> {
  // AI cost Phase 3 (owner-approved 2026-12-31): the model chosen for this job in Settings → AI models (Sonnet 5.6 unless
  // changed). A cheaper model that can't finish (refused, cut off, rejected, unreadable or an AI error) hands the same
  // request to Sonnet 5.6 once: these drafts have no tools, so nothing was done by the first try.
  const { modelForKind } = await import("../aiModels");
  const model = await modelForKind(options.usageKind).catch(() => SESSION_MODEL_ID);
  try {
    return await runMessagesApiDraftWith(options, model);
  } catch (error) {
    const code = error instanceof ManagedAgentDemoError ? error.code : null;
    if (model === SESSION_MODEL_ID || options.signal?.aborted || code === "CANCELLED" || code === "MISSING_API_KEY" || code === "INVALID_PAYLOAD") throw error;
    console.warn(`[claude-usage] ${model} couldn't finish (${code ?? "error"}); handed to ${SESSION_MODEL_ID}`);
    return runMessagesApiDraftWith(options, SESSION_MODEL_ID);
  }
}

async function runMessagesApiDraftWith(options: InitialLeadDraftOptions, model: string): Promise<RunResult> {
  if (!nonempty(options.userPrompt)) throw new ManagedAgentDemoError("INVALID_PAYLOAD", undefined, undefined, "not_started");
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key || !key.trim()) throw new ManagedAgentDemoError("MISSING_API_KEY", undefined, undefined, "not_started");
  if (options.signal?.aborted) throw new ManagedAgentDemoError("CANCELLED", undefined, undefined, "not_started");
  const cacheTtl = options.cacheTtl ?? "5m";
  const started = Date.now();
  let messageId: string | undefined;
  try {
    let message: Anthropic.Message;
    // Same fixed address as the session path; no environment setting can redirect it.
    const create = (schema: Record<string, unknown> | undefined) => new Anthropic({ apiKey: key, baseURL: ORIGIN, maxRetries: 0 }).messages.create({
      model,
      max_tokens: MESSAGES_API_MAX_TOKENS,
      output_config: { effort: MESSAGES_API_EFFORT, ...(schema ? { format: { type: "json_schema" as const, schema } } : {}) },
      ...(options.systemPrompt ? { system: systemBlocks(options.systemPrompt, options.sharedSystemChars, cacheTtl) } : {}),
      messages: [{ role: "user", content: options.userPrompt }],
    }, options.signal ? { signal: options.signal } : undefined);
    try {
      try {
        message = await create(options.outputSchema);
      } catch (error) {
        // A rejected answer format (400) never stops the reply: the same request once more without it.
        if (!options.outputSchema || !(error instanceof Anthropic.APIError) || error.status !== 400 || options.signal?.aborted) throw error;
        console.warn("[claude-usage] answer format not accepted (400); sent once without it");
        message = await create(undefined);
      }
    } catch (error) {
      // Never keep or log the provider error body.
      if (error instanceof Anthropic.APIUserAbortError || options.signal?.aborted) throw new ManagedAgentDemoError("CANCELLED");
      if (error instanceof Anthropic.APIError && typeof error.status === "number") {
        const ambiguous = error.status >= 500 || error.status === 408;
        throw new ManagedAgentDemoError(ambiguous ? "UNKNOWN_POST_OUTCOME" : "PROVIDER_HTTP_ERROR", undefined, error.status, ambiguous ? "unknown" : "rejected");
      }
      throw new ManagedAgentDemoError("UNKNOWN_POST_OUTCOME");
    }
    if (!object(message) || !nonempty(message.id) || !Array.isArray(message.content) || !object(message.usage)) {
      throw new ManagedAgentDemoError("INVALID_RESPONSE");
    }
    messageId = message.id;
    const usage = message.usage;
    logMessagesApiUsage({ transport: "messages_api", messageId, model: String(message.model), cacheTtl,
      inputTokens: usage.input_tokens ?? 0,
      cacheCreation5mTokens: usage.cache_creation?.ephemeral_5m_input_tokens ?? 0,
      cacheCreation1hTokens: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0, outputTokens: usage.output_tokens ?? 0,
      stopReason: message.stop_reason ?? null, durationMs: Date.now() - started });
    // AI cost recording (owner-approved 2026-12-28): counts only, handed to the listener; never changes the reply.
    try {
      usageListener?.({ kind: options.usageKind ?? null, model: String(message.model), inputTokens: usage.input_tokens ?? 0,
        cacheReadTokens: usage.cache_read_input_tokens ?? 0, cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
        outputTokens: usage.output_tokens ?? 0, cacheWrite1hTokens: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
        durationMs: Date.now() - started, stopReason: message.stop_reason ?? null, systemChars: options.systemPrompt?.length ?? 0,
        messageChars: options.userPrompt.length });
    } catch { /* recording never changes the outcome */ }
    await options.onTrace?.({ stage: "http_response", method: "POST", path: "/v1/messages", status: 200, sessionId: messageId });
    // Thinking blocks are ignored; anything other than thinking and text is unexpected with no tools.
    if (message.content.some(block => !["text", "thinking", "redacted_thinking"].includes(block.type))) {
      throw new ManagedAgentDemoError("INVALID_RESPONSE", messageId);
    }
    const finalSmsText = message.content.flatMap(block => block.type === "text" ? [block.text] : []).join("");
    // A refusal, a cut-off reply or an empty reply is an incomplete turn, as on the session path.
    if (message.stop_reason !== "end_turn" || !finalSmsText.trim()) throw new ManagedAgentDemoError("INCOMPLETE_TURN", messageId);
    await options.onEvent?.({ id: messageId, type: "agent.message", texts: [finalSmsText] });
    await options.onTrace?.({ stage: "completed", sessionId: messageId });
    return { sessionId: messageId, agentId: EXISTING_AGENT_ID, agentVersion: EXISTING_AGENT_VERSION,
      environmentId: EXISTING_ENVIRONMENT_ID, agentMessages: [{ providerEventId: messageId, text: finalSmsText }],
      finalSmsText, toolCalls: [] };
  } catch (error) {
    const safe = error instanceof ManagedAgentDemoError ? error : new ManagedAgentDemoError("HOOK_FAILED", messageId);
    try { void Promise.resolve(options.onTrace?.({ stage: "failed", sessionId: messageId, code: safe.code })).catch(() => undefined); }
    catch { /* redacted */ }
    throw safe;
  }
}
/** First-lead drafting with exact caller instructions and no tools or business
 * operations. Replaces only the session system; never edits the saved agent. */
export function runInitialLeadDraft(options: InitialLeadDraftOptions): Promise<RunResult> {
  return runInitialLeadDraftOn(CLAUDE_TRANSPORT, options);
}
/** The same draft on an explicit connection (tests and the comparison run use both). */
export function runInitialLeadDraftOn(transport: "messages_api" | "managed_agents", options: InitialLeadDraftOptions): Promise<RunResult> {
  if (typeof options.systemPrompt !== "string") {
    throw new ManagedAgentDemoError("INVALID_PAYLOAD", undefined, undefined, "not_started");
  }
  if (transport === "messages_api") return runMessagesApiDraft(options);
  const backend: Backend = {
    tools: [],
    callTool() { throw new ManagedAgentDemoError("UNSAFE_TOOL"); },
  };
  return runManagedAgentSession({ backend, simulatedPayload: options.userPrompt,
    systemOverride: options.systemPrompt, allowEmptyTools: true, usageKind: options.usageKind ?? "customer_reply",
    signal: options.signal, onEvent: options.onEvent, onTrace: options.onTrace });
}

export interface WeeklyCommunicationReviewOptions {
  readonly reviewOnly: true;
  readonly backend: Backend;
  readonly systemPrompt: string;
  readonly reviewPayload: string;
  readonly signal?: AbortSignal;
  readonly onEvent?: RunOptions["onEvent"];
  readonly onTrace?: RunOptions["onTrace"];
}
/** Dedicated weekly evidence review through the same saved agent/model/session
 * transport. Only immutable in-memory communication snapshot reads are exposed;
 * no customer-response drafting, business dispatch, sending or saved-agent edits. */
export function runWeeklyCommunicationReview(options: WeeklyCommunicationReviewOptions): Promise<RunResult> {
  const allowed = new Set(["get_weekly_review_manifest", "read_weekly_sms", "read_weekly_human_calls", "read_weekly_ai_calls", "read_weekly_emails"]);
  if (options.reviewOnly !== true || typeof options.systemPrompt !== "string" ||
      !options.backend || !Array.isArray(options.backend.tools) || options.backend.tools.length !== allowed.size ||
      new Set(options.backend.tools.map(tool => tool.name)).size !== allowed.size ||
      options.backend.tools.some(tool => !allowed.has(tool.name))) {
    throw new ManagedAgentDemoError("INVALID_BACKEND", undefined, undefined, "not_started");
  }
  const backend: Backend = {
    tools: options.backend.tools,
    callTool(name, input, providerEventId) {
      if (!allowed.has(name)) throw new ManagedAgentDemoError("UNSAFE_TOOL");
      return options.backend.callTool(name, input, providerEventId);
    },
  };
  return runManagedAgentSession({ backend, simulatedPayload: options.reviewPayload,
    systemOverride: options.systemPrompt, signal: options.signal, usageKind: "weekly_review",
    onEvent: options.onEvent, onTrace: options.onTrace });
}
