/**
 * The model Command Chat's AI teammates (Maya, Grant, Elena, Felix, Rafael, Marcus…) answer with in their board chats and
 * threads, for their timers and follow-through, and for their 7 AM morning update posts (owner-approved 2026-12-24:
 * "Sonnet 5.6"). Kept separate from SALES_AGENT_MODEL on purpose: the salesperson AI that texts customers, Instinct and
 * the morning meeting stay on their own model. Roll back by setting this to "claude-sonnet-5-5".
 */
export const COMMAND_CHAT_MODEL = "claude-sonnet-5-6";
