---
name: agent-posts
description: Rule for how anything an AI agent posts is shown in LeadFlow (Maya, Felix, Mabel, Madison, Rafael, Scarlett, Bloom, Nia and every board teammate or future agent). Read before building, changing, mocking up or reviewing any screen, card, thread, list, notification or Home item that shows something an agent posted or said.
---

# Every agent post shows the agent's picture

The owner, 2026-12-19: "any postings by agents has their picture".

## Rules
1. Everything an AI agent posts shows that agent's picture and name next to it. This covers:
   - chat messages, replies and thread replies;
   - plans, plan updates and the final "all done" summary;
   - call results;
   - morning updates;
   - cards an agent delivers;
   - Home briefings and anything new built later.
2. Never hide the picture to save space. Agent posts are never grouped under an earlier message, even when the same
   agent posts several messages in a row. (People's own messages may still be grouped as before.)
3. The picture comes from the existing photo lookup. Don't add new image files or a second list of photos.
   - Chat, boards and threads: `aiPostPhoto(message)` in `client/src/pages/CommandChatExactLive.tsx`. Staff messages
     are also saved with the role "agent", so it checks the name against the AI teammates' photos
     (`teammatePhoto(name)` in `client/src/baseboard/boardRoom.ts`).
   - Cards an agent delivers: `boardPhotoFor(name, photoMap)`, where Madison uses Maya's picture.
   - Home: `portraitFor` in `client/src/baseboard/morningUpdate.ts`.
4. A new agent gets their photo in `client/src/baseboard/boardRoom.ts` (and their own voice in
   `server/maya/morning.ts` AGENT_VOICES) before they post anything.
5. Agents are AI (see the board-agents skill). Don't add "AI" badges or labels the owner didn't ask for.
6. Every change that shows agent posts includes a test that an agent post keeps its picture. For example, two agent
   messages in a row must both show the agent's photo.
