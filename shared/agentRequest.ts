// Cards an AI teammate makes itself while doing what someone asked on a board (owner-approved 2026-12-20). The agent's
// booking change reuses Instinct's task card, which records the board request as the task's message
// ("<person> in <place>: <request>", server/maya/tools.ts) under the agent's own source id. These helpers tell such a card
// apart so it reads as the person's request to the agent, not as something the customer texted.

/** Source ids of tasks an agent makes (server/maya/tools.ts: MAYA_SOURCE_PREFIX and teammateIdentity). */
const MAYA_PREFIX = "maya-chat:";
const TEAMMATE_PREFIX = /^board-ai:([a-z]+):/;

/** The board message the agent was answering when it made the card (its id in the source id), or null. */
export function agentRequestMessageId(sourceMessageId: string | null | undefined): number | null {
  const id = /^(?:maya-chat:|board-ai:[a-z]+:)(\d+):/.exec(sourceMessageId ?? "")?.[1];
  const value = id ? Number(id) : NaN;
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export type AgentRequest = {
  /** The AI teammate who made the card. */
  agent: string;
  /** Who asked, as the board shows them. */
  asker: string;
  /** Where they asked: "Command Chat" or "the … board". */
  place: string;
  /** What they asked, without the "<person> in <place>:" start. */
  request: string;
};

/** The board request behind a card an agent made, or null for every other task (customer texts, emails, calls, Instinct). */
export function agentRequest(task: { sourceMessageId?: string | null; sourceText?: string | null }): AgentRequest | null {
  const id = task.sourceMessageId ?? "";
  const teammate = TEAMMATE_PREFIX.exec(id)?.[1];
  const agent = id.startsWith(MAYA_PREFIX) ? "Maya" : teammate ? teammate.charAt(0).toUpperCase() + teammate.slice(1) : null;
  if (!agent) return null;
  const said = /^(.+?) in (Command Chat|the .+? board): ([\s\S]*)$/.exec((task.sourceText ?? "").trim());
  if (!said) return null;
  return { agent, asker: said[1].trim(), place: said[2], request: said[3].trim() };
}
