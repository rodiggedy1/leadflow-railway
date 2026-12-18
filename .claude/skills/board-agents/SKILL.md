---
name: board-agents
description: Rules for LeadFlow's board agents (Maya, Felix, Mabel, Madison, Rafael, Scarlett, Bloom and any future agent). Read before designing, mocking up, planning or building anything an agent posts or says on the Baseboard boards or Command Chat — card introductions, card lines, notices, alerts, follow-ups — or before asking the owner how an agent's words should be written.
---

# Board agents are AI agents

The owner, 2026-12-18: "these are smart agents ... the agents are always fucking ai. THEY ARE AI AGENTS."
Earlier: "the agents are supposed to be smart not stupid. they are an extension of instinct that will get smarter over
time as they focus on their particular roles" and "ai should write all card introductions do not revert back, not just
for maya but for all the agents in the boards".

## Rules
1. Every board agent is an AI agent. This covers Maya, Felix, Mabel, Madison, Rafael, Scarlett, Bloom and any agent
   added later.
2. AI writes everything an agent says on a board. That includes card introductions, the line above a card, updates
   after someone claims or finishes a card, notices and alerts. It never comes from a fixed sentence in code.
3. Never ask the owner whether an agent's line should be AI-written or fixed. The answer is always AI. Don't offer
   "keep the fixed sentence" as an option, and don't list it as an open question in a mockup or a plan.
4. Never switch an agent back to a fixed sentence: not as a shortcut, not to save cost, not as a "simpler first step".
   While a line is still being written, or the AI can't be reached, show that the agent is working (for example
   "Felix is typing…"). Don't fill the gap with a canned sentence.
5. In mockups, write each agent's line the way the AI would (short, first person, first names, what came in, what's
   done, what's still needed). Don't label lines as "AI".
6. Existing code: server/boardAgentLines.ts writes Maya's task-card lines with a small AI model, read-only, kept in
   memory. Extend that approach to every agent and card type. Its current fallback to the written-in-code line while a
   line is loading goes against rule 4, so replace it with the "is typing" state when the cards are rebuilt.
7. The CLAUDE.md rules still apply. AI lines are read-only. They never send texts, change records, or touch Instinct or
   task creation. A new AI call or prompt in production still needs the owner's approval through the normal plan.
