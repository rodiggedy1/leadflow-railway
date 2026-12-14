/**
 * Tool-based sales agent (Phase 2 proof of concept, owner-approved 2026-12-14): one reply to a customer's text.
 *
 * Isolated: nothing in the live SMS pipeline calls this. It writes nothing, sends nothing and only reads through the
 * tools in ./tools. The caller (the staging-only comparison runner) passes the conversation so far and gets back the
 * reply text plus a record of every step, for side-by-side review.
 *
 * Flow: Claude reads the conversation, calls read-only tools (at most MAX_TOOL_ROUNDS rounds, MAX_TOOL_CALLS calls), and
 * writes a reply. LeadFlow then checks the reply: every $ amount must come from a verified tool result (or the
 * conversation), no past or wrong-weekday dates, no "you're booked" and no "that time is available". If a check fails,
 * Claude is told what to fix once; if it still fails the reply is HELD (in a live system: for staff), never sent as is.
 */
import Anthropic from "@anthropic-ai/sdk";
import { SALES_AGENT_POLICY } from "./policy";
import { SALES_AGENT_TOOLS, runSalesAgentTool, type SalesAgentContext } from "./tools";
import { upcomingCallDays } from "../callBookingQuote";

export const SALES_AGENT_NAME = "sales-agent-v1";
export const SALES_AGENT_MODEL = "claude-sonnet-5-5";
export const MAX_TOOL_ROUNDS = 4;
export const MAX_TOOL_CALLS = 10;
const MAX_TOKENS = 4000;
const MAX_REPLY_CHARS = 1200;

export type SalesAgentEffort = "low" | "medium" | "high";
export interface SalesAgentMessage { from: "customer" | "agent"; text: string }

/** The one Messages API call this agent makes. Injected so tests run offline with scripted answers. */
export interface SalesAgentClient {
  create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
}
/** Optional step recorder (the staging Inspector). Never changes the outcome. */
export interface SalesAgentTrace { event(kind: string, data: Record<string, unknown>): void; usage(model: string, usage: Anthropic.Usage): void }

export interface SalesAgentStep {
  kind: "model_call" | "tool_call" | "check";
  ms: number;
  detail: Record<string, unknown>;
}
export interface SalesAgentReply {
  outcome: "reply" | "held";
  text: string;
  /** Amounts (cents) verified by tools so far, including earlier turns: pass back in on the next turn. */
  verifiedAmountsCents: number[];
  /** A booking the customer agreed to, recorded by prepare_booking (nothing was booked). */
  bookingProposal: Record<string, unknown> | null;
  problems: string[];
  steps: SalesAgentStep[];
  modelCalls: number;
  toolCalls: number;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
  ms: number;
}

export interface SalesAgentTurnInput {
  client: SalesAgentClient;
  context: SalesAgentContext;
  /** The conversation so far, oldest first; the last message is the customer's text being answered. */
  history: SalesAgentMessage[];
  /** Amounts verified on earlier turns (from the previous SalesAgentReply). */
  verifiedAmountsCents?: number[];
  /** Customer's name from our records or the lead, if known. */
  customerName?: string | null;
  effort?: SalesAgentEffort;
  model?: string;
  trace?: SalesAgentTrace;
}

/** The live client: fixed Anthropic address, the SDK's automatic retries off (same settings as the current AI). */
export function createSalesAgentClient(apiKey: string): SalesAgentClient {
  const sdk = new Anthropic({ apiKey, baseURL: "https://api.anthropic.com", maxRetries: 0 });
  return { create: params => sdk.messages.create(params) };
}

/** Customer texts become user turns, ours assistant turns; same-sender texts are joined. Claude's history must start
 * with the customer, so a conversation we opened starts with a short note saying so. */
export function conversationMessages(history: SalesAgentMessage[]): Anthropic.MessageParam[] {
  const messages: Anthropic.MessageParam[] = [];
  for (const message of history) {
    const text = message.text.trim();
    if (!text) continue;
    const role = message.from === "customer" ? "user" : "assistant";
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content = `${last.content as string}\n\n${text}`;
    else messages.push({ role, content: text });
  }
  if (messages[0]?.role === "assistant") messages.unshift({ role: "user", content: "[LeadFlow note: we texted this customer first; their reply follows.]" });
  if (!messages.length || messages[messages.length - 1].role !== "user") throw new Error("The last message must be the customer's.");
  return messages;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTH_PATTERN = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

/** Dollar amounts in a text, in cents ("$1,259" → 125900, "$45.50" → 4550). */
export function dollarAmountsCents(text: string): number[] {
  return Array.from(text.matchAll(/\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/g),
    match => Number(match[1].replace(/,/g, "")) * 100 + (match[2] ? Number(match[2].padEnd(2, "0")) : 0));
}

/** Dates written like "Tuesday, December 15" or "Dec 15th": past dates (within the last 60 days) and a weekday that
 * doesn't match the date. Today is taken in New York time. */
export function dateProblems(text: string, nowMs: number): string[] {
  const today = upcomingCallDays(nowMs, 1)[0].date;
  const [year] = today.split("-").map(Number);
  const problems: string[] = [];
  const pattern = new RegExp(`(?:\\b(${WEEKDAYS.join("|")}|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\\.?,?\\s+)?\\b${MONTH_PATTERN}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, "gi");
  for (const match of Array.from(text.matchAll(pattern))) {
    const month = MONTHS.findIndex(name => name.startsWith(match[2].toLowerCase().slice(0, 3)));
    const day = Number(match[3]);
    if (month < 0 || day < 1 || day > 31) continue;
    const at = (y: number) => new Date(Date.UTC(y, month, day, 12));
    const todayAt = new Date(`${today}T12:00:00Z`).getTime();
    let date = at(year);
    const daysAgo = (todayAt - date.getTime()) / 86_400_000;
    if (daysAgo > 60) date = at(year + 1);
    else if (daysAgo > 0) { problems.push(`"${match[0].trim()}" is in the past (today is ${today}).`); continue; }
    if (match[1]) {
      const said = WEEKDAYS.findIndex(name => name.startsWith(match[1].toLowerCase().slice(0, 3)));
      if (said !== date.getUTCDay()) problems.push(`"${match[0].trim()}": that date is a ${WEEKDAYS[date.getUTCDay()][0].toUpperCase()}${WEEKDAYS[date.getUTCDay()].slice(1)}. Use get_calendar.`);
    }
  }
  return problems;
}

const BOOKED_CLAIMS = [
  /\b(you'?re|you are|you have been|you'?ve been|we'?ve got you|i'?ve got you|got you) (all )?(booked|scheduled|confirmed|reserved|down for)\b/i,
  /\b(i|we)('?ve| have)? (just )?(booked|scheduled|reserved|confirmed) (you|your|it|the|that)\b/i,
  /\b(booking|appointment|cleaning|visit|spot) (is|has been) (now )?(booked|confirmed|scheduled|reserved|locked in)\b/i,
  /\byou'?re all set for\b/i,
];
const AVAILABLE_CLAIMS = [
  /\b(we have|there'?s|we'?ve got|we do have) (an? )?(opening|openings|availability|spot|slot)s?\b/i,
  /\b(time|slot|day|date|window|morning|afternoon|that|(\d{1,2}(:\d{2})?\s?(am|pm))) (is|are) (wide )?(open|available|free)\b/i,
];

/** The after-reply checks. Each problem is a plain sentence Claude can act on. */
export function checkReply(text: string, allowedAmountsCents: ReadonlySet<number>, nowMs: number): string[] {
  const problems: string[] = [];
  if (!text.trim()) return ["The reply is empty."];
  const unverified = dollarAmountsCents(text).filter(cents => !allowedAmountsCents.has(cents));
  if (unverified.length) problems.push(`These amounts don't match any price from the tools: ${Array.from(new Set(unverified)).map(c => `$${(c / 100).toFixed(c % 100 ? 2 : 0)}`).join(", ")}. Use get_price and quote its numbers exactly; never add or estimate.`);
  problems.push(...dateProblems(text, nowMs));
  if (BOOKED_CLAIMS.some(pattern => pattern.test(text))) problems.push("It says the cleaning is booked/confirmed/scheduled. You can't book: say the team will confirm.");
  if (AVAILABLE_CLAIMS.some(pattern => pattern.test(text))) problems.push("It says a time is open or available. You can't see availability: treat it as their preference.");
  if (/\*\*|^#{1,3} /m.test(text)) problems.push("It uses markdown (** or #). Text messages are plain text.");
  if (text.length > MAX_REPLY_CHARS) problems.push(`It is ${text.length} characters; keep it under ${MAX_REPLY_CHARS} (it's a text message).`);
  return problems;
}

function textOf(message: Anthropic.Message): string {
  return message.content.filter((block): block is Anthropic.TextBlock => block.type === "text").map(block => block.text).join("\n").trim();
}

/** Writes one reply. Throws only when the model can't be reached at all (the caller records it as an error). */
export async function runSalesAgentTurn(input: SalesAgentTurnInput): Promise<SalesAgentReply> {
  const started = Date.now();
  const model = input.model ?? SALES_AGENT_MODEL;
  const steps: SalesAgentStep[] = [];
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const allowed = new Set<number>(input.verifiedAmountsCents ?? []);
  // Amounts already in the conversation (ours from earlier verified replies, or a number the customer said) may be repeated.
  for (const message of input.history) for (const cents of dollarAmountsCents(message.text)) allowed.add(cents);
  let bookingProposal: Record<string, unknown> | null = null;
  let modelCalls = 0;
  let toolCalls = 0;
  const trace = (kind: string, data: Record<string, unknown>) => { try { input.trace?.event(kind, data); } catch { /* never changes the outcome */ } };

  const today = upcomingCallDays(input.context.nowMs, 1)[0];
  const tools = SALES_AGENT_TOOLS.map((tool, index) => index === SALES_AGENT_TOOLS.length - 1
    ? { ...tool, cache_control: { type: "ephemeral" as const } } : tool) as unknown as Anthropic.Tool[];
  const system: Anthropic.TextBlockParam[] = [
    { type: "text", text: SALES_AGENT_POLICY, cache_control: { type: "ephemeral" } },
    { type: "text", text: `Today is ${today.day} (${today.date}), New York time.${input.customerName ? ` The customer's name on file: ${input.customerName}.` : ""}` },
  ];
  const messages = conversationMessages(input.history);
  trace("context", { model, effort: input.effort ?? "medium", historyMessages: input.history.length, systemChars: SALES_AGENT_POLICY.length });

  /** Runs the tool loop until Claude writes a reply (no more tool calls). */
  const writeReply = async (): Promise<string> => {
    for (let round = 0; ; round++) {
      const noMoreTools = round >= MAX_TOOL_ROUNDS || toolCalls >= MAX_TOOL_CALLS;
      const callStarted = Date.now();
      const response = await input.client.create({
        model, max_tokens: MAX_TOKENS, system, tools, messages,
        output_config: { effort: input.effort ?? "medium" },
        ...(noMoreTools ? { tool_choice: { type: "none" as const } } : {}),
      } as Anthropic.MessageCreateParamsNonStreaming);
      modelCalls++;
      usage.inputTokens += response.usage.input_tokens;
      usage.outputTokens += response.usage.output_tokens;
      usage.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0;
      usage.cacheWriteTokens += response.usage.cache_creation_input_tokens ?? 0;
      try { input.trace?.usage(model, response.usage); } catch { /* never changes the outcome */ }
      const calls = response.content.filter((block): block is Anthropic.ToolUseBlock => block.type === "tool_use");
      const detail = { round, stopReason: response.stop_reason, toolCalls: calls.map(call => call.name), outputTokens: response.usage.output_tokens };
      steps.push({ kind: "model_call", ms: Date.now() - callStarted, detail });
      trace("model_call", detail);
      if (!calls.length || response.stop_reason !== "tool_use") {
        // A cut-off tool call is never answered, so it is left out of the history.
        const content = response.content.filter(block => block.type !== "tool_use");
        if (content.length) messages.push({ role: "assistant", content });
        return textOf(response);
      }
      messages.push({ role: "assistant", content: response.content });

      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const call of calls) {
        const toolStarted = Date.now();
        if (toolCalls >= MAX_TOOL_CALLS) {
          results.push({ type: "tool_result", tool_use_id: call.id, is_error: true, content: "Tool limit reached for this reply. Answer with what you have." });
          continue;
        }
        toolCalls++;
        const result = await runSalesAgentTool(call.name, call.input, input.context);
        for (const cents of result.amountsCents) allowed.add(cents);
        if (result.proposal) bookingProposal = result.proposal;
        results.push({ type: "tool_result", tool_use_id: call.id, content: JSON.stringify(result.output) });
        const toolDetail = { tool: call.name, input: call.input, output: result.output };
        steps.push({ kind: "tool_call", ms: Date.now() - toolStarted, detail: toolDetail });
        trace("tool_call", toolDetail);
      }
      messages.push({ role: "user", content: results });
    }
  };

  let text = await writeReply();
  let problems = checkReply(text, allowed, input.context.nowMs);
  steps.push({ kind: "check", ms: 0, detail: { attempt: 1, problems } });
  trace("validation", { attempt: 1, problems });
  if (problems.length) {
    // One chance to fix it. The note is ours, never shown to the customer.
    messages.push({ role: "user", content: `[LeadFlow check, not from the customer] Your reply was not sent:\n- ${problems.join("\n- ")}\nWrite the reply to the customer again.` });
    text = await writeReply();
    problems = checkReply(text, allowed, input.context.nowMs);
    steps.push({ kind: "check", ms: 0, detail: { attempt: 2, problems } });
    trace("validation", { attempt: 2, problems });
  }
  const outcome = problems.length ? "held" : "reply";
  trace("final_message", { outcome, text, problems });
  return {
    outcome, text, verifiedAmountsCents: Array.from(allowed).sort((a, b) => a - b), bookingProposal, problems, steps,
    modelCalls, toolCalls, usage, ms: Date.now() - started,
  };
}
