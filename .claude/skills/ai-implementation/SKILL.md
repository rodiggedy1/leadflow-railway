---
name: ai-implementation
description: Required before planning, building or changing anything in LeadFlow that calls an AI model (Claude, OpenAI or any other), including agent lines, board sorting, translation, drafts, replies, summaries, memory, classifiers, and any new "the agent does X" feature. Also required before choosing, naming, copying or changing a model, or switching a feature from one AI provider to another (for example when OpenAI fails), and before changing effort, max_tokens, thinking, answer format, or what the AI is given to read. Discuss first, reuse the proven AI call, never pick an untested model.
---

# AI work: discuss first, reuse what works, never an untested model

The owner, 2026-12-18, after the board agent lines failed on production:
"make a skill to discuss first for any ai implementations don't just choose a fucking new model we have never tested"
and earlier the same day: "yes reuse what we already fucking have man", "stop making up new shit",
"we are talking don't jump ahead while we are still figuring it out".

## What went wrong (so it never happens again)
- The board agent lines were built with their own Claude call on `claude-haiku-5-5`, a model nothing else on
  production used. It never returned a line on production.
- A line written in code hid the failure until the card redesign removed it. Then the cards showed "typing…" forever,
  and later nothing at all.
- The first "fix" (more tokens) was a guess that was never tested against the real AI.
- The real fix was to reuse the salesperson's call, which already works on production.
- `server/boardRouting.ts` (board sorting) was built the same way, on the same untested model.
- 2026-12-21, the Spanish translation line: the OpenAI account ran out of credits, so it was moved to Claude. This skill
  was not read. The model was first copied from board sorting (`claude-haiku-5-5`, the one this skill says does not
  work), then from Maya's own client. The owner, 2026-12-21: "make sure it's the same model you don't know if it's haiku
  model", "it's not haiku model i'm sure you fucked that up", "make a skill for this so you choose the right models
  always going forward". Fixed by moving it onto the proven call (rule 2), like the board agent lines.

## Which model, where (checked in the code 2026-12-21; re-check with the grep in rule 3 before relying on it)
| What | How it calls the AI | Model | Use for new work? |
|---|---|---|---|
| Instinct texts, board agent lines, Spanish translation line | `runInitialLeadDraftOn("messages_api", …)` in `server/instinct/claudeAgentClient.ts` | `SESSION_MODEL_ID` (`claude-sonnet-5-5`) | **Yes: the default for every new AI call** |
| Sales agent, Maya (live, meeting) | own tool loop: `createSalesAgentClient` + `SALES_AGENT_MODEL` in `server/instinct/salesAgent/agent.ts` | `claude-sonnet-5-5` | Only for an agent that uses tools, and only with the owner's OK |
| Board sorting | its own call in `server/boardRouting.ts` | `BOARD_SORT_MODEL` (`claude-haiku-5-5`) | **Never copy it.** Not proven on production (open item below) |
| ~47 older features (lead webhooks, follow-ups, Live Text Monitor, call transcripts, language detection…) | `invokeLLM` in `server/_core/llm.ts` (OpenAI) | `gpt-4o` | **No.** The OpenAI account ran out of credits on 2026-12-21; the owner chose Claude for new work |
| Manus leftovers (csReplyStream, csElevateStream, csDraftEnrichment) | Forge LLM | Manus | No. Don't touch without a ticket (CLAUDE.md) |

How to choose:
1. Start from the first row. New code calls `runInitialLeadDraftOn("messages_api", { systemPrompt, userPrompt, outputSchema })`
   and reads `result.finalSmsText`. It never names a model.
2. Never copy a model name or model constant from a neighbouring file, from memory, or from a list of "latest models".
   The model is whatever the proven call uses.
3. If the owner says the model is wrong, don't argue from memory. Show the exact lines from the code (file and line),
   then fix it the way this skill says.
4. Say in the plan, in plain words, which row of the table the feature uses.

## The rules
1. **Discuss before building.** For any AI feature or change, first write a short plain-language proposal and wait for
   the owner's answer. Do not write code while the owner is still talking it through. The proposal covers:
   - what the AI will do and why AI is needed for it;
   - which existing AI call it will reuse (rule 2);
   - exactly what the AI reads: which facts, which part of the conversation, and that nothing is cut short;
   - what happens when the AI fails or is slow (no hidden fallback text: the owner must be able to see a failure);
   - cost per call compared with what already runs;
   - every limit, retry or cap, each marked "asked" or "recommendation" (see the `release-restrictions` skill).
2. **Reuse the proven AI call.** The call that works on production today is the salesperson's:
   `runInitialLeadDraftOn("messages_api", { systemPrompt, userPrompt, outputSchema })` in
   `server/instinct/claudeAgentClient.ts`. It covers the model (`SESSION_MODEL_ID`), `MESSAGES_API_MAX_TOKENS`,
   `MESSAGES_API_EFFORT`, the answer format, refusal and cut-off handling, and usage logging. Use it as is.
   - Do not write a new `new Anthropic(...).messages.create(...)` call or copy its settings into new constants.
   - If the shared call truly cannot do the job, say why in the proposal and let the owner decide.
3. **Never choose a model that has not been proven on production.**
   - Before naming any model, check which models production code actually uses and works with:
     `git grep -n "claude-" origin/main -- server`
   - "Proven" means it is used on `main` by a feature the owner sees working. Being in `main` is not enough:
     `claude-haiku-5-5` is in `main` and does not work there.
   - A different model (cheaper, faster or newer) is a recommendation for the owner, never a default. If the owner
     approves one, it needs a real test first. The sandbox cannot reach the AI, so the test needs a staging run with the
     owner, or another check the owner agrees to.
4. **Never hide an AI failure.** No canned or code-written text in place of an AI answer, and no "typing…" that can
   last forever. A failure must leave a trace: the card shows no line, and the log says so.
5. **No unrequested limits on what the AI reads or writes:** no character cuts, message counts, time windows,
   minimum lengths, daily caps or concurrency caps unless the owner asked for them. Recommend them instead.
6. **Say what was not tested.** Offline tests use a fake AI. In every report, say plainly that the real AI was not
   called, and what the owner should look at after the release to confirm it works.

## Checklist before saying an AI change is ready
- [ ] The owner agreed to the proposal (rule 1), and their words are quoted in the release notes.
- [ ] The call goes through `runInitialLeadDraftOn("messages_api", …)`, or the owner approved an exception.
- [ ] No new model name, model constant or own AI client anywhere:
      `git diff origin/main -- server | grep -nE "claude-|gpt-|_MODEL|new Anthropic|createSalesAgentClient|invokeLLM"`
      shows nothing new (except with the owner's written OK).
- [ ] A test pins that the new code calls `runInitialLeadDraftOn("messages_api", …)` and names no model (example:
      `server/smsTranslate.test.ts`).
- [ ] No fallback text, and no "typing…" without an end.
- [ ] Every limit is listed in the release notes (the `release-restrictions` skill).
- [ ] The report says the real AI was not called offline and gives the post-release check.

## Open item (recommendation, waiting for the owner)
- Board sorting (`server/boardRouting.ts`, `BOARD_SORT_MODEL = "claude-haiku-5-5"`, `max_tokens: 300`, 2 at a time)
  should move onto the salesperson's call. Ask the owner before changing it.
