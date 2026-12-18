---
name: release-restrictions
description: Required before any LeadFlow change is called ready for staging or production, and before writing release notes or release steps. Lists every restriction, limit, cap, assumption and blocker the change builds in, marks which ones the owner asked for, and removes or asks about the rest. Also read while planning or building anything with a limit in it (caps, timeouts, retries, cut-offs, queues, size limits, "at most", "only when", fallbacks, defaults that hide or block something).
---

# Restrictions, assumptions and blockers — list them before every release

The owner, 2026-12-18, after finding a daily cap and other limits they never asked for:
"from now on write a skill where you have to write a list of restrictions assumptions and blockers that you build into
each release. before the release. ... do not add restrictions i did not ask for. you can recommend them not
unilaterally decide."

## The rule
**Never build in a restriction the owner did not ask for.** If you think one is a good idea, recommend it in the plan and
explain why in one plain sentence. Build it only after the owner says yes. Without a yes, it doesn't go in the code.

This covers anything that makes the product do less than the owner asked, or stop, wait, skip, hide or give up:
- caps and limits: per day, per hour, per card, per customer, maximum counts, queue sizes;
- timeouts, retry waits and back-off, polling that stops after N tries;
- "only when…" conditions, cut-off dates ("cards older than 14 days"), size or length limits;
- fallbacks that hide a failure (a backup line, a default value, a silent skip);
- defaults chosen by Claude (a switch off by default, a model, an effort level, a token limit);
- anything that runs "at most N at a time".

A limit that only exists in a test, or that the platform imposes (an API's own limit, Railway, TiDB), is not one you
added. Still list it under **Assumptions** if the release depends on it.

## Before every release (staging or production)
Write a section called **Restrictions, assumptions and blockers** in the release notes
(docs/claude/releases/<date>-<name>.md). Show the same list to the owner in chat before giving the release steps.

### 1. Restrictions built into this release
List every restriction in the changed code: new ones, and existing ones the change relies on or changes. For each,
give:
- **What it does,** in plain words (for example "the board stops checking for a line after 1 minute");
- **Where it is** (`file:line`);
- **Who asked for it:** "owner asked, <date/quote>" or "NOT asked — recommendation".

Every item marked **NOT asked** must be removed before release, unless the owner approves it after seeing this list.
Do not release with an unapproved restriction still in the code.

### 2. Assumptions
List what must be true for the change to work, and say how each was checked or that it wasn't. Examples:
- "the AI model answers within 1024 tokens";
- "production has the AI key";
- "main is still at <sha>";
- "the AI was never called offline, so the first real call happens on production".

Say plainly when something can only be proven on production, so the owner knows what to look at first.

### 3. Blockers
List anything that stops the change from working, or stops the owner from releasing it. Examples:
- a missing key on staging;
- main has moved;
- a test baseline changed;
- something only the owner can do in a dashboard.

If there are none, write "None".

### 4. What happens when it fails
For each new external call (AI, Stripe, SMS…), say what the owner sees if it fails, and confirm it is not hidden by a
fallback the owner didn't ask for.

## Every time something is ready for production
Give the owner the full release steps without being asked. Each command goes in its own code block, with the real
values filled in:
- the branch;
- the full release commit SHA;
- the full expected live `main` SHA;
- a `pre-production-<date>-<name>` rollback tag;
- the dry run first, then the real run;
- what to check after the deploy;
- the code rollback and the database rollback.

## Lessons (why this exists)
- **2026-12-18:** Maya's AI line shipped with a daily cap (4,000), a queue cap (400), a 10-minute retry wait, a polling
  cut-off and a 200-token answer limit. None were asked for. The token limit made the AI fail almost every time. A
  hidden backup line covered that up until the backup was removed, and then every card showed "… is typing…" (also not
  asked for). Listing these before release would have caught all of it.
